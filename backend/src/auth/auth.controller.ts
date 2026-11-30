import { Body, Controller, HttpCode, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { Public } from './auth.decorators';
import { LoginDto } from './auth.dto';
import { AuthService } from './auth.service';
import { LoginThrottle } from './login-throttle.service';
import { LoginResponse, Role } from './auth.types';

/** Dirección de quien llama (detrás de nginx llega en X-Real-IP). */
const clientIp = (req: Request) => String(req.headers['x-real-ip'] ?? req.ip ?? 'desconocida');

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly throttle: LoginThrottle,
  ) {}

  /** Cuenta los errores de contraseña (un 401 suma, un ingreso correcto reinicia) y frena si son demasiados. */
  private async guarded(role: Role, dto: LoginDto, req: Request, login: () => Promise<LoginResponse>) {
    const ip = clientIp(req);
    await this.throttle.assertAllowed(role, dto.username, ip);
    try {
      const result = await login();
      await this.throttle.reset(role, dto.username, ip);
      return result;
    } catch (err) {
      if ((err as { getStatus?: () => number }).getStatus?.() === 401) await this.throttle.recordFailure(role, dto.username, ip);
      throw err;
    }
  }

  @Public()
  @Post('admin/login')
  @HttpCode(200)
  adminLogin(@Body() dto: LoginDto, @Req() req: Request) {
    return this.guarded('admin', dto, req, () => this.auth.loginAdmin(dto.username, dto.password));
  }

  @Public()
  @Post('agent/login')
  @HttpCode(200)
  agentLogin(@Body() dto: LoginDto, @Req() req: Request) {
    return this.guarded('agent', dto, req, () => this.auth.loginAgent(dto.username, dto.password));
  }

  @Public()
  @Post('caller/login')
  @HttpCode(200)
  callerLogin(@Body() dto: LoginDto, @Req() req: Request) {
    return this.guarded('caller', dto, req, () => this.auth.loginCaller(dto.username, dto.password));
  }
}
