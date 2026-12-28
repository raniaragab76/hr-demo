export const config = {
  databaseUrl: process.env.DATABASE_URL || null,
  appDatabaseUrl: process.env.APP_DATABASE_URL || process.env.DATABASE_URL || null,
  pgPort: Number(process.env.PG_PORT || 55432),
  pgHost: process.env.PG_HOST || '127.0.0.1',
  dbName: process.env.DB_NAME || 'eyada',
  appDbUser: 'clinic_app',
  appDbPassword: process.env.APP_DB_PASSWORD || 'clinic_app_pw',
  adminUser: 'postgres',
  adminPassword: 'postgres',
  port: Number(process.env.PORT || 3000),
  baseDomain: process.env.BASE_DOMAIN || 'localhost',
  sessionDays: 7,
  uploadDir: new URL('../uploads/', import.meta.url).pathname
};
