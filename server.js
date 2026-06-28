const express = require('express');
const session = require('express-session');
const sqlite3 = require('sqlite3').verbose();
const bcrypt = require('bcrypt');
const path = require('path');
const mongoose = require('mongoose');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.urlencoded({ extended: true }));
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));
app.use(
  session({
    secret: process.env.SESSION_SECRET || 'gym-secret-key',
    resave: false,
    saveUninitialized: false,
    cookie: { maxAge: 24 * 60 * 60 * 1000 },
  })
);

const useMongo = !!process.env.MONGO_URI;
let UserModel = null;

if (useMongo) {
  mongoose
    .connect(process.env.MONGO_URI, { dbName: process.env.MONGO_DB || undefined })
    .then(() => console.log('Connected to MongoDB.'))
    .catch((err) => {
      console.error('MongoDB connection error:', err.message);
      process.exit(1);
    });

  const userSchema = new mongoose.Schema({
    username: { type: String, unique: true, required: true },
    password: { type: String, required: true },
    fullName: String,
    email: String,
    phone: String,
    plan: String,
    createdAt: Date,
  });

  UserModel = mongoose.model('User', userSchema);
  console.log('Using MongoDB for user storage');
} else {
  const db = new sqlite3.Database(path.join(__dirname, 'gym.db'), (err) => {
    if (err) {
      console.error('Unable to connect to SQLite database:', err.message);
      process.exit(1);
    }
    console.log('Connected to SQLite database.');
  });

  db.run(
    `CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT UNIQUE,
      password TEXT,
      fullName TEXT,
      email TEXT,
      phone TEXT,
      plan TEXT,
      createdAt TEXT
    )`
  );

  // attach to app for use in routes
  app.locals.sqliteDb = db;
}

function requireAuth(req, res, next) {
  if (req.session && req.session.userId) {
    next();
  } else {
    res.redirect('/login.html');
  }
}

app.post('/register', async (req, res) => {
  const { username, password, fullName, email, phone, plan } = req.body;

  if (!username || !password || !fullName || !email) {
    return res.redirect('/register.html?error=Please+fill+all+required+fields');
  }

  try {
    const hashedPassword = await bcrypt.hash(password, 10);
    const createdAt = new Date();

    if (useMongo) {
      try {
        const user = new UserModel({
          username,
          password: hashedPassword,
          fullName,
          email,
          phone,
          plan,
          createdAt,
        });
        await user.save();
        req.session.userId = user._id.toString();
        req.session.username = user.username;
        req.session.fullName = user.fullName;
        return res.redirect('/dashboard');
      } catch (err) {
        console.error('Mongo registration error:', err.message);
        const message = err.code === 11000 ? 'Username+already+taken' : 'Registration+failed';
        return res.redirect(`/register.html?error=${message}`);
      }
    } else {
      const db = app.locals.sqliteDb;
      db.run(
        'INSERT INTO users (username, password, fullName, email, phone, plan, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?)',
        [username, hashedPassword, fullName, email, phone, plan, createdAt.toISOString()],
        function (err) {
          if (err) {
            console.error(err.message);
            const message = err.message.includes('UNIQUE') ? 'Username+already+taken' : 'Registration+failed';
            return res.redirect(`/register.html?error=${message}`);
          }

          req.session.userId = this.lastID;
          req.session.username = username;
          req.session.fullName = fullName;
          res.redirect('/dashboard');
        }
      );
    }
  } catch (error) {
    console.error('Registration error:', error);
    res.redirect('/register.html?error=Registration+failed');
  }
});

app.post('/login', async (req, res) => {
  const { username, password } = req.body;

  if (!username || !password) {
    return res.redirect('/login.html?error=Enter+username+and+password');
  }

  if (useMongo) {
    try {
      const user = await UserModel.findOne({ username }).exec();
      if (!user) return res.redirect('/login.html?error=Invalid+credentials');
      const isValid = await bcrypt.compare(password, user.password);
      if (!isValid) return res.redirect('/login.html?error=Invalid+credentials');

      req.session.userId = user._id.toString();
      req.session.username = user.username;
      req.session.fullName = user.fullName;
      return res.redirect('/dashboard');
    } catch (err) {
      console.error('Login error (mongo):', err.message);
      return res.redirect('/login.html?error=Login+failed');
    }
  }

  // sqlite path
  const db = app.locals.sqliteDb;
  db.get('SELECT * FROM users WHERE username = ?', [username], async (err, user) => {
    if (err) {
      console.error(err.message);
      return res.redirect('/login.html?error=Login+failed');
    }

    if (!user) {
      return res.redirect('/login.html?error=Invalid+credentials');
    }

    const isValid = await bcrypt.compare(password, user.password);
    if (!isValid) {
      return res.redirect('/login.html?error=Invalid+credentials');
    }

    req.session.userId = user.id;
    req.session.username = user.username;
    req.session.fullName = user.fullName;
    res.redirect('/dashboard');
  });
});

app.post('/logout', (req, res) => {
  req.session.destroy(() => {
    res.redirect('/login.html');
  });
});

app.get('/dashboard', requireAuth, (req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'dashboard.html'));
});

// API endpoint to return current user's profile (used by dashboard.js)
app.get('/api/me', requireAuth, async (req, res) => {
  try {
    if (useMongo) {
      const user = await UserModel.findById(req.session.userId).lean().exec();
      if (!user) return res.status(404).json({ message: 'User not found' });
      return res.json({
        username: user.username,
        fullName: user.fullName,
        email: user.email,
        phone: user.phone,
        plan: user.plan,
      });
    }

    const db = app.locals.sqliteDb;
    db.get('SELECT username, fullName, email, phone, plan FROM users WHERE id = ?', [req.session.userId], (err, row) => {
      if (err) {
        console.error('SQLite fetch error:', err.message);
        return res.status(500).json({ message: 'Server error' });
      }
      if (!row) return res.status(404).json({ message: 'User not found' });
      res.json(row);
    });
  } catch (err) {
    console.error('API /api/me error:', err.message);
    res.status(500).json({ message: 'Server error' });
  }
});

app.listen(PORT, () => {
  console.log(`Gym website backend is running at http://localhost:${PORT}`);
});
