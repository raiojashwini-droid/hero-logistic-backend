const express = require('express');
const router = express.Router();
const { rateLimit } = require('express-rate-limit');
const AuthController = require('../controllers/AuthController');
const { verifyToken } = require('../middlewares/auth');

const loginRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  handler: (req, res) => res.status(429).json({
    success: false,
    message: 'Too many attempts. Please try again in 15 minutes.'
  })
});

router.use(['/login', '/register', '/forgot-password', '/reset-password'], loginRateLimit);

router.post('/login', AuthController.login);
router.post('/logout', AuthController.logout);

// Protected routes
router.get('/me', verifyToken, AuthController.me);
router.post('/impersonate', verifyToken, AuthController.impersonate);
router.post('/impersonate/exit', verifyToken, AuthController.exitImpersonate);

module.exports = router;
