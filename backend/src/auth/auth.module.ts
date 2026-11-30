import { Global, Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AgentActiveCache } from './agent-active.cache';
import { AuthController } from './auth.controller';
import { AuthGuard } from './auth.guard';
import { AuthService } from './auth.service';
import { LoginThrottle } from './login-throttle.service';

@Global()
@Module({
  controllers: [AuthController],
  providers: [AuthService, AgentActiveCache, LoginThrottle, { provide: APP_GUARD, useClass: AuthGuard }],
  exports: [AuthService, AgentActiveCache],
})
export class AuthModule {}
