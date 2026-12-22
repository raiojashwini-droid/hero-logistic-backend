
const express = require('express');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const helmet = require('helmet');
const { verifyToken } = require('./src/middlewares/auth');

const apiRoutes = require('./src/routes/index');
const errorHandler = require('./src/middlewares/errorHandler');

// Initialize app
const app = express();
const PORT = process.env.PORT || 5000;
const allowedOrigins = new Set(
  (process.env.ALLOWED_ORIGINS || '')
    .split(',')
    .map(origin => origin.trim())
    .filter(Boolean)
);

if (process.env.NODE_ENV !== 'production') {
  allowedOrigins.add('http://localhost:5173');
  allowedOrigins.add('http://localhost:3000');
}

if (process.env.RAILWAY_ENVIRONMENT) {
  app.set('trust proxy', 1);
}

// Middleware
const path = require('path');

app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  contentSecurityPolicy: false
}));

const corsOptions = {
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.has(origin)) {
      return callback(null, true);
    }
    return callback(new Error('Origin not allowed by CORS'));
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS'],
  allowedHeaders: [
    'Content-Type',
    'Authorization',
    'bypass-tunnel-reminder',
    'x-requested-with',
    'Accept',
    'x-company-id',
    'x-tenant-id',
    'X-Company-Id',
    'X-Tenant-Id'
  ]
};
app.use(cors(corsOptions));
app.options(/.*$/, cors(corsOptions));
app.use(express.json({ limit: '10mb' }));
app.use(express.urlencoded({ extended: true, limit: '10mb' }));
app.use(cookieParser());
app.use('/uploads', cors(), express.static(path.join(__dirname, 'public/uploads')));
app.use(express.static(path.join(__dirname, 'public')));

const { analyticsLogger } = require('./src/middleware/analyticsLogger');

// Base API routes
app.use(analyticsLogger);
// Role-based access guard (rules: src/config/rbacPolicy.js). Runs before every API router.
const { rbacGuard } = require('./src/middlewares/rbacGuard');
app.use('/api/v1', rbacGuard);
app.use('/api', rbacGuard);
app.use('/api/v1/warehouse-inventory', require('./src/routes/WarehouseInventoryRoutes'));
app.use('/api/warehouse-inventory', require('./src/routes/WarehouseInventoryRoutes'));
app.use('/api/v1', apiRoutes);
app.use('/api', apiRoutes);


// Health check and demo sync endpoints
app.get('/', (req, res) => {
  res.json({ message: 'Hero Logistics Backend API is running', status: 'OK', version: '2026-10-30-demo-sync-v1' });
});

app.post('/api/v1/auth/ensure-demo', (req, res, next) => {
  if (process.env.ENABLE_DEMO_SEED !== 'true') {
    return res.sendStatus(404);
  }
  return verifyToken(req, res, next);
}, async (req, res, next) => {
  if (req.user?.role !== 'SUPER_ADMIN') {
    return res.status(403).json({ success: false, message: 'SUPER_ADMIN role required.' });
  }
  try {
    const ensureDemoUsers = require('./src/utils/seedDemoUsers');
    await ensureDemoUsers();
    res.json({ success: true, message: 'All 9 demo portal accounts synchronized' });
  } catch (e) {
    next(e);
  }
});

// Global Error handling middleware
app.use(errorHandler);

// Start Server
app.listen(PORT, async () => {
  console.log(`🚀 Backend server running on http://localhost:${PORT}`);
  try {
    const syncMissingVehicleColumns = require('./src/utils/syncDbColumns');
    await syncMissingVehicleColumns();
  } catch (err) {
    console.warn('Startup DB column sync notice:', err.message);
  }
  if (process.env.ENABLE_DEMO_SEED === 'true') {
    try {
      const ensureDemoUsers = require('./src/utils/seedDemoUsers');
      await ensureDemoUsers();
    } catch (err) {
      console.warn('Startup Demo users sync notice:', err.message);
    }
  }
});

