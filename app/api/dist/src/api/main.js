"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
require("reflect-metadata");
const core_1 = require("@nestjs/core");
const express_1 = require("express");
const app_module_1 = require("./app.module");
const core_service_1 = require("./core.service");
async function bootstrap() {
    const app = await core_1.NestFactory.create(app_module_1.AppModule, { bodyParser: false, logger: ['error', 'warn'] });
    app.use((0, express_1.json)({ limit: '25mb' })); // Excel uploads arrive as base64 in JSON
    app.enableCors({ origin: true, credentials: true });
    const core = app.get(core_service_1.CoreService);
    const mode = await core.start();
    const port = Number(process.env.API_PORT || 3001);
    await app.listen(port);
    console.log(`API on http://localhost:${port} - database: ${mode}`);
}
bootstrap();
