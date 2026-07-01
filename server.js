require("dotenv").config();

let express = require("express");
let cors = require("cors");
let http = require("http");
let { Server } = require("socket.io");
let { ObjectId } = require("mongodb");

let { messageCollec, photoCollec, userCollec } = require("./config/db");
let { upload, cloudinary } = require("./config/cloudinary");

let app = express();
app.use(express.json());
app.use(cors());

app.post("/upload", upload.single("file"), (req, res) => {
  let obj = {
    username: req.body.username,
    caption: req.body.caption,
    file_url: req.file.path,
    file_name: req.file.filename,
  }
  photoCollec.insertOne(obj)
  .then((result)=>res.send(result))
  .catch((err)=>res.send(err))
});

app.get("/files",(req,res)=>{
  photoCollec.find().toArray()
  .then((result)=>res.send(result))
  .catch((err)=>res.send(err))
});

app.delete("/delete/:id", (req, res) => {
  let id = req.params.id;
  let _id = new ObjectId(id);
  photoCollec.findOne({ _id })
  .then((obj)=>{
    cloudinary.uploader.destroy(obj.file_name);
    return photoCollec.deleteOne({ _id });
  })
  .then((result) => res.send(result))
  .catch((err) => res.send(err));
});

app.post("/chat/upload", upload.single("file"), (req, res) => {
  let result = {
    file_url: req.file.path,
    file_name: req.file.filename,
    mime_type: req.file.mimetype,
    size: req.file.size,
  };
  res.send(result);
});

app.get("/chat/search", async (req, res) => {
  try {
    let q = req.query.q || "";
    let results = await messageCollec.find({
      deleted: { $ne: true },
      $or: [
        { message: { $regex: q, $options: "i" } },
        { senderName: { $regex: q, $options: "i" } },
      ],
    }).sort({ createdAt: -1 }).limit(50).toArray();
    res.send(results);
  } catch (err) {
    res.status(500).send(err);
  }
});

let httpServer = http.createServer(app);
let io = new Server(httpServer, { cors: { origin: "*" } });

let onlineUsers = {};

io.on("connection", async (socket) => {
  console.log("Connected:", socket.id);

  socket.on("register", async (email) => {
    socket.data.email = email;
    onlineUsers[email] = true;
    io.emit("onlineUsers", Object.keys(onlineUsers));
    await userCollec.updateOne(
      { email },
      { $set: { email, online: true, lastSeen: new Date() } },
      { upsert: true }
    );
  });

  socket.on("getHistory", () => {
    messageCollec.find({ deleted: { $ne: true } }).sort({ createdAt: 1 }).toArray()
      .then((result) => socket.emit("history", result))
      .catch((err) => console.log(err));
  });

  socket.on("message", async (data) => {
    let doc = {
      senderId: data.senderId,
      senderName: data.senderName,
      message: data.message || "",
      type: data.type || "text",
      fileUrl: data.fileUrl || "",
      fileName: data.fileName || "",
      fileSize: data.fileSize || 0,
      mimeType: data.mimeType || "",
      replyTo: data.replyTo || null,
      replyPreview: data.replyPreview || null,
      reactions: {},
      edited: false,
      editedAt: null,
      deleted: false,
      pinned: false,
      seenBy: [data.senderId],
      forwarded: data.forwarded || false,
      forwardedFrom: data.forwardedFrom || null,
      createdAt: new Date(),
    };
    try {
      let result = await messageCollec.insertOne(doc);
      doc._id = result.insertedId;
      io.emit("message", doc);
    } catch (err) {
      console.log(err);
    }
  });

  socket.on("reaction", async (data) => {
    try {
      let _id = new ObjectId(data.messageId);
      let msg = await messageCollec.findOne({ _id });
      if (!msg) return;
      let reactions = msg.reactions || {};
      let users = reactions[data.reaction] || [];
      let idx = users.indexOf(data.email);
      if (idx > -1) {
        users.splice(idx, 1);
        if (users.length === 0) delete reactions[data.reaction];
        else reactions[data.reaction] = users;
      } else {
        reactions[data.reaction] = [...users, data.email];
      }
      await messageCollec.updateOne({ _id }, { $set: { reactions } });
      io.emit("reaction", { _id: data.messageId, reactions });
    } catch (err) {
      console.log(err);
    }
  });

  socket.on("editMessage", async (data) => {
    try {
      let _id = new ObjectId(data.messageId);
      await messageCollec.updateOne({ _id }, { $set: { message: data.newMessage, edited: true, editedAt: new Date() } });
      io.emit("messageEdited", { _id: data.messageId, message: data.newMessage, edited: true, editedAt: new Date() });
    } catch (err) {
      console.log(err);
    }
  });

  socket.on("deleteMessage", async (data) => {
    try {
      let _id = new ObjectId(data.messageId);
      await messageCollec.updateOne({ _id }, { $set: { deleted: true } });
      io.emit("messageDeleted", { _id: data.messageId });
    } catch (err) {
      console.log(err);
    }
  });

  socket.on("forwardMessage", async (data) => {
    let doc = {
      senderId: data.senderId,
      senderName: data.senderName,
      message: data.message,
      type: data.type || "text",
      fileUrl: data.fileUrl || "",
      fileName: data.fileName || "",
      fileSize: data.fileSize || 0,
      mimeType: data.mimeType || "",
      replyTo: null,
      replyPreview: null,
      reactions: {},
      edited: false,
      editedAt: null,
      deleted: false,
      pinned: false,
      seenBy: [],
      forwarded: true,
      forwardedFrom: data.forwardedFrom || "",
      createdAt: new Date(),
    };
    try {
      let result = await messageCollec.insertOne(doc);
      doc._id = result.insertedId;
      io.emit("message", doc);
    } catch (err) {
      console.log(err);
    }
  });

  socket.on("pinMessage", async (data) => {
    try {
      let _id = new ObjectId(data.messageId);
      await messageCollec.updateOne({ _id }, { $set: { pinned: data.pinned } });
      io.emit("messagePinned", { _id: data.messageId, pinned: data.pinned });
    } catch (err) {
      console.log(err);
    }
  });

  socket.on("seen", async (data) => {
    try {
      let _id = new ObjectId(data.messageId);
      let msg = await messageCollec.findOne({ _id });
      if (!msg) return;
      let seenBy = msg.seenBy || [];
      if (!seenBy.includes(data.email)) {
        seenBy.push(data.email);
        await messageCollec.updateOne({ _id }, { $set: { seenBy } });
        io.emit("seen", { _id: data.messageId, seenBy });
      }
    } catch (err) {
      console.log(err);
    }
  });

  socket.on("typing", (data) => {
    socket.broadcast.emit("typing", data);
  });

  socket.on("stopTyping", (data) => {
    socket.broadcast.emit("stopTyping", data);
  });

  socket.on("getOnlineUsers", () => {
    socket.emit("onlineUsers", Object.keys(onlineUsers));
  });

  socket.on("disconnect", async () => {
    console.log("Disconnected:", socket.id);
    let email = socket.data.email;
    if (email) {
      delete onlineUsers[email];
      io.emit("onlineUsers", Object.keys(onlineUsers));
      await userCollec.updateOne(
        { email },
        { $set: { online: false, lastSeen: new Date() } }
      );
      io.emit("userOffline", { email, lastSeen: new Date() });
    }
  });
});

httpServer.listen(3000, () => console.log("Server is alive at 3000"));