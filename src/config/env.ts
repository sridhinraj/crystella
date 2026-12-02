import dotenv from 'dotenv';
dotenv.config();

const rawJwtSecret = process.env.JWT_SECRET;
const nodeEnv = process.env.NODE_ENV || 'development';

if (nodeEnv === 'production' && (!rawJwtSecret || rawJwtSecret === 'crystella_default_secret_key')) {
  console.warn(
    '[SECURITY WARNING] JWT_SECRET environment variable is not set to a strong production secret!'
  );
}

export const config = {
  port: parseInt(process.env.PORT || '5000', 10),
  jwtSecret: rawJwtSecret || 'crystella_default_secret_key',
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '30d',
  nodeEnv,
  googleClientId: process.env.GOOGLE_CLIENT_ID || '',
};
