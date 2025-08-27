const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const cors = require('cors');
const { v4: uuidv4 } = require('uuid');
const path = require('path');

const app = express();
const server = http.createServer(app);

// 配置CORS
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// 静态文件服务
app.use(express.static(path.join(__dirname, 'public')));

// 服务器配置
const PORT = process.env.PORT || 3000;

// 存储上传的文件
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// 创建uploads目录（如果不存在）
const fs = require('fs');
if (!fs.existsSync(path.join(__dirname, 'uploads'))) {
  fs.mkdirSync(path.join(__dirname, 'uploads'));
}

// 处理语音上传
const multer = require('multer');
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    cb(null, 'uploads/')
  },
  filename: function (req, file, cb) {
    cb(null, Date.now() + '-' + file.originalname)
  }
});
const upload = multer({ storage: storage });

app.post('/upload-audio', upload.single('audio'), (req, res) => {
  if (!req.file) {
    return res.json({ success: false, message: '音频文件未上传' });
  }
  
  res.json({
    success: true,
    url: `/uploads/${req.file.filename}`
  });
});

// Socket.IO 配置
const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});

// 系统配置
const systemConfig = {
  adminPassword: '19qdxmtyjya!',
  groups: [
    { id: 'group1', password: '123456789', name: '特殊群聊1' },
    { id: 'group2', password: 'qwertyuiop', name: '特殊群聊2' }
  ]
};

// 存储所有用户
const users = [];

// 存储所有消息
const messages = {
  'all': [] // 公共聊天室消息
  // 群聊消息将动态添加，如 'group1': [], 'group2': []
};

// 初始化群聊消息存储
systemConfig.groups.forEach(group => {
  messages[group.id] = [];
});

// 生成头像URL
function generateAvatar(name) {
  // 简单哈希函数，根据用户名生成一致的头像
  let hash = 0;
  for (let i = 0; i < name.length; i++) {
    hash = name.charCodeAt(i) + ((hash << 5) - hash);
  }
  return `https://picsum.photos/seed/${hash}/200/200`;
}

// 解析登录信息
function parseLoginInfo(input) {
  // 检查是否是管理员登录
  if (input.startsWith(systemConfig.adminPassword + ' ')) {
    const name = input.substring(systemConfig.adminPassword.length + 1).trim() || '管理员';
    return {
      type: 'admin',
      name: name
    };
  }
  
  // 检查是否是群聊用户登录
  for (const group of systemConfig.groups) {
    if (input.startsWith(group.password + ' ')) {
      const name = input.substring(group.password.length + 1).trim() || '群成员';
      return {
        type: 'group',
        groupId: group.id,
        name: name
      };
    }
  }
  
  // 普通用户
  return {
    type: 'normal',
    name: input.trim()
  };
}

// 处理Socket连接
io.on('connection', (socket) => {
  console.log('新客户端连接:', socket.id);
  
  // 处理登录
  socket.on('login', (data, callback) => {
    const { name: inputName } = data;
    
    if (!inputName || inputName.trim() === '') {
      return callback({ success: false, message: '昵称不能为空' });
    }
    
    // 解析登录信息
    const loginInfo = parseLoginInfo(inputName);
    
    // 创建用户对象
    const user = {
      id: socket.id,
      name: loginInfo.name,
      avatar: generateAvatar(loginInfo.name),
      isAdmin: loginInfo.type === 'admin',
      isMuted: false,
      groups: [] // 用户所属的特殊群聊
    };
    
    // 如果是群聊用户，添加到对应的群聊
    if (loginInfo.type === 'group') {
      user.groups.push(loginInfo.groupId);
      // 加入对应的房间
      socket.join(loginInfo.groupId);
    }
    
    // 加入公共聊天室
    socket.join('all');
    
    // 存储用户
    users.push(user);
    
    // 发送系统消息
    if (!user.isAdmin) { // 管理员加入不通知
      const joinMessage = {
        id: uuidv4(),
        chatId: 'all',
        sender: { id: 'system', name: '系统消息' },
        content: `${user.name} 加入了聊天室`,
        type: 'system',
        timestamp: new Date().toISOString()
      };
      
      messages['all'].push(joinMessage);
      io.to('all').emit('newMessage', joinMessage);
    }
    
    // 返回登录成功信息
    callback({
      success: true,
      user: user,
      onlineUsers: users.filter(u => !u.isAdmin), // 不显示管理员
      history: messages['all'],
      groups: user.isAdmin ? systemConfig.groups : user.groups.map(groupId => 
        systemConfig.groups.find(g => g.id === groupId)
      )
    });
    
    // 通知其他用户有新用户加入
    if (!user.isAdmin) {
      io.to('all').emit('userJoined', user);
    }
  });
  
  // 处理发送消息
  socket.on('sendMessage', (message) => {
    const user = users.find(u => u.id === socket.id);
    
    if (!user) return;
    
    // 检查用户是否被禁言
    if (user.isMuted) {
      return socket.emit('errorMessage', '您已被禁言，无法发送消息');
    }
    
    // 构建完整消息对象
    const newMessage = {
      id: uuidv4(),
      chatId: message.chatId,
      sender: {
        id: user.id,
        name: user.name,
        avatar: user.avatar
      },
      content: message.content,
      type: message.type || 'text',
      timestamp: new Date().toISOString()
    };
    
    // 存储消息
    if (!messages[newMessage.chatId]) {
      messages[newMessage.chatId] = [];
    }
    messages[newMessage.chatId].push(newMessage);
    
    // 限制消息历史记录长度
    if (messages[newMessage.chatId].length > 1000) {
      messages[newMessage.chatId].shift();
    }
    
    // 发送消息到目标聊天室
    if (newMessage.chatId === 'all') {
      // 公共聊天室消息发送给所有人
      io.to('all').emit('newMessage', newMessage);
    } else if (systemConfig.groups.some(g => g.id === newMessage.chatId)) {
      // 群聊消息发送给群成员
      io.to(newMessage.chatId).emit('newMessage', newMessage);
    } else {
      // 私聊消息发送给双方
      io.to(newMessage.chatId).emit('newMessage', newMessage);
      socket.emit('newMessage', newMessage);
    }
  });
  
  // 处理文件上传
  socket.on('fileUpload', (fileData) => {
    const user = users.find(u => u.id === socket.id);
    
    if (!user) return;
    
    // 检查用户是否被禁言
    if (user.isMuted) {
      return socket.emit('errorMessage', '您已被禁言，无法发送文件');
    }
    
    // 构建文件消息
    const fileMessage = {
      id: uuidv4(),
      chatId: fileData.chatId,
      sender: {
        id: user.id,
        name: user.name,
        avatar: user.avatar
      },
      content: {
        name: fileData.filename,
        size: fileData.size,
        url: `/uploads/${Date.now()}-${fileData.filename}` // 模拟URL
      },
      type: fileData.fileType,
      timestamp: new Date().toISOString()
    };
    
    // 存储消息
    if (!messages[fileMessage.chatId]) {
      messages[fileMessage.chatId] = [];
    }
    messages[fileMessage.chatId].push(fileMessage);
    
    // 发送文件消息
    if (fileMessage.chatId === 'all') {
      io.to('all').emit('newMessage', fileMessage);
    } else if (systemConfig.groups.some(g => g.id === fileMessage.chatId)) {
      io.to(fileMessage.chatId).emit('newMessage', fileMessage);
    } else {
      io.to(fileMessage.chatId).emit('newMessage', fileMessage);
      socket.emit('newMessage', fileMessage);
    }
    
    socket.emit('fileUploaded', { success: true });
  });
  
  // 处理禁言用户
  socket.on('muteUser', (userId) => {
    const admin = users.find(u => u.id === socket.id && u.isAdmin);
    if (!admin) return;
    
    const user = users.find(u => u.id === userId);
    if (user && !user.isAdmin) { // 不能禁言管理员
      user.isMuted = true;
      
      // 发送系统消息
      const systemMessage = {
        id: uuidv4(),
        chatId: 'all',
        sender: { id: 'system', name: '系统消息' },
        content: `${user.name} 已被管理员禁言`,
        type: 'system',
        timestamp: new Date().toISOString()
      };
      
      messages['all'].push(systemMessage);
      io.to('all').emit('newMessage', systemMessage);
      
      // 通知所有用户该用户已被禁言
      io.emit('userUpdated', user);
    }
  });
  
  // 处理解除禁言
  socket.on('unmuteUser', (userId) => {
    const admin = users.find(u => u.id === socket.id && u.isAdmin);
    if (!admin) return;
    
    const user = users.find(u => u.id === userId);
    if (user) {
      user.isMuted = false;
      
      // 发送系统消息
      const systemMessage = {
        id: uuidv4(),
        chatId: 'all',
        sender: { id: 'system', name: '系统消息' },
        content: `${user.name} 的禁言已被解除`,
        type: 'system',
        timestamp: new Date().toISOString()
      };
      
      messages['all'].push(systemMessage);
      io.to('all').emit('newMessage', systemMessage);
      
      // 通知所有用户该用户已解除禁言
      io.emit('userUpdated', user);
    }
  });
  
  // 处理踢出用户
  socket.on('kickUser', (userId) => {
    const admin = users.find(u => u.id === socket.id && u.isAdmin);
    if (!admin) return;
    
    const user = users.find(u => u.id === userId);
    if (user && !user.isAdmin) { // 不能踢出管理员
      // 发送系统消息
      const systemMessage = {
        id: uuidv4(),
        chatId: 'all',
        sender: { id: 'system', name: '系统消息' },
        content: `${user.name} 已被管理员移出聊天室`,
        type: 'system',
        timestamp: new Date().toISOString()
      };
      
      messages['all'].push(systemMessage);
      io.to('all').emit('newMessage', systemMessage);
      
      // 从用户列表移除
      const index = users.findIndex(u => u.id === userId);
      if (index !== -1) {
        users.splice(index, 1);
      }
      
      // 通知用户被踢出
      io.to(userId).emit('kicked');
      
      // 通知其他用户该用户已离开
      io.emit('userLeft', user);
    }
  });
  
  // 管理员修改密码
  socket.on('updatePassword', (data) => {
    const admin = users.find(u => u.id === socket.id && u.isAdmin);
    if (!admin) return;
    
    if (data.type === 'admin') {
      systemConfig.adminPassword = data.newPassword;
      socket.emit('passwordUpdated', { success: true, message: '管理员密码已更新' });
    } else if (data.type === 'group') {
      const group = systemConfig.groups.find(g => g.id === data.groupId);
      if (group) {
        group.password = data.newPassword;
        socket.emit('passwordUpdated', { success: true, message: '群聊密码已更新' });
      } else {
        socket.emit('passwordUpdated', { success: false, message: '群聊不存在' });
      }
    }
  });
  
  // 管理员修改群名
  socket.on('updateGroupName', (data) => {
    const admin = users.find(u => u.id === socket.id && u.isAdmin);
    if (!admin) return;
    
    const group = systemConfig.groups.find(g => g.id === data.groupId);
    if (group) {
      group.name = data.newName;
      
      // 通知该群的所有成员群名已更改
      io.to(data.groupId).emit('groupUpdated', {
        id: group.id,
        name: group.name
      });
      
      socket.emit('groupNameUpdated', { success: true, message: '群聊名称已更新' });
    } else {
      socket.emit('groupNameUpdated', { success: false, message: '群聊不存在' });
    }
  });
  
  // 管理员添加新群聊
  socket.on('addNewGroup', (data) => {
    const admin = users.find(u => u.id === socket.id && u.isAdmin);
    if (!admin) return;
    
    const newGroup = {
      id: `group${systemConfig.groups.length + 1}`,
      password: data.password,
      name: data.name
    };
    
    systemConfig.groups.push(newGroup);
    messages[newGroup.id] = []; // 初始化消息存储
    
    socket.emit('groupAdded', { 
      success: true, 
      message: '新群聊已添加',
      group: newGroup
    });
  });
  
  // 处理用户断开连接
  socket.on('disconnect', () => {
    console.log('客户端断开连接:', socket.id);
    
    const userIndex = users.findIndex(u => u.id === socket.id);
    if (userIndex !== -1) {
      const user = users[userIndex];
      users.splice(userIndex, 1);
      
      // 管理员离开不通知
      if (!user.isAdmin) {
        // 发送系统消息
        const leaveMessage = {
          id: uuidv4(),
          chatId: 'all',
          sender: { id: 'system', name: '系统消息' },
          content: `${user.name} 离开了聊天室`,
          type: 'system',
          timestamp: new Date().toISOString()
        };
        
        messages['all'].push(leaveMessage);
        io.to('all').emit('newMessage', leaveMessage);
        
        // 通知其他用户该用户已离开
        io.emit('userLeft', user);
      }
    }
  });
  
  // 处理消息撤回
  socket.on('retractMessage', (messageId) => {
    const user = users.find(u => u.id === socket.id);
    if (!user) return;
    
    // 查找消息并撤回
    for (const chatId in messages) {
      const msgIndex = messages[chatId].findIndex(m => m.id === messageId);
      if (msgIndex !== -1) {
        // 只有消息发送者或管理员可以撤回消息
        if (messages[chatId][msgIndex].sender.id === user.id || user.isAdmin) {
          messages[chatId].splice(msgIndex, 1);
          
          // 通知相关用户消息已撤回
          if (chatId === 'all') {
            io.to('all').emit('messageRetracted', messageId);
          } else if (systemConfig.groups.some(g => g.id === chatId)) {
            io.to(chatId).emit('messageRetracted', messageId);
          } else {
            io.to(chatId).emit('messageRetracted', messageId);
            socket.emit('messageRetracted', messageId);
          }
          
          return;
        }
      }
    }
  });
  
  // 处理修改昵称
  socket.on('changeNickname', (newName) => {
    const user = users.find(u => u.id === socket.id);
    if (!user || !newName || newName.trim() === '') return;
    
    const oldName = user.name;
    user.name = newName.trim();
    user.avatar = generateAvatar(newName.trim()); // 更新头像
    
    // 发送系统消息通知昵称变更
    const systemMessage = {
      id: uuidv4(),
      chatId: 'all',
      sender: { id: 'system', name: '系统消息' },
      content: `${oldName} 已更名为 ${user.name}`,
      type: 'system',
      timestamp: new Date().toISOString()
    };
    
    messages['all'].push(systemMessage);
    io.to('all').emit('newMessage', systemMessage);
    
    // 通知所有用户该用户信息已更新
    io.emit('userUpdated', user);
    
    // 向用户返回更新后的信息
    socket.emit('nicknameChanged', {
      success: true,
      user: user
    });
  });
});

// 首页路由
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// 启动服务器
server.listen(PORT, () => {
  console.log(`服务器运行在 http://localhost:${PORT}`);
});
