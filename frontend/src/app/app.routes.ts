import { Routes } from '@angular/router';
import { adminGuard, agentGuard, callerGuard } from './core/guards';

export const routes: Routes = [
  { path: '', pathMatch: 'full', redirectTo: 'agente/login' },

  // Administrador
  {
    path: 'admin/login',
    data: { role: 'admin' },
    loadComponent: () => import('./pages/login/login.component').then((m) => m.LoginComponent),
  },
  {
    path: 'admin',
    canActivate: [adminGuard],
    loadComponent: () =>
      import('./pages/admin-layout/admin-layout.component').then((m) => m.AdminLayoutComponent),
    children: [
      { path: '', pathMatch: 'full', redirectTo: 'monitoreo' },
      {
        path: 'monitoreo',
        loadComponent: () => import('./pages/monitor/monitor.component').then((m) => m.MonitorComponent),
      },
      {
        path: 'agentes',
        loadComponent: () => import('./pages/agents/agents.component').then((m) => m.AgentsComponent),
      },
      {
        path: 'campanas',
        data: { kind: 'campaigns' },
        loadComponent: () =>
          import('./pages/catalog-manager/catalog-manager.component').then((m) => m.CatalogManagerComponent),
      },
      {
        path: 'productos',
        data: { kind: 'products' },
        loadComponent: () =>
          import('./pages/catalog-manager/catalog-manager.component').then((m) => m.CatalogManagerComponent),
      },
      {
        path: 'llamantes',
        loadComponent: () => import('./pages/callers/callers.component').then((m) => m.CallersComponent),
      },
      {
        path: 'ia',
        loadComponent: () => import('./pages/ai-agent/ai-agent.component').then((m) => m.AiAgentComponent),
      },
      {
        path: 'proveedores',
        loadComponent: () => import('./pages/providers/providers.component').then((m) => m.ProvidersComponent),
      },
    ],
  },

  // Agente
  {
    path: 'agente/login',
    data: { role: 'agent' },
    loadComponent: () => import('./pages/login/login.component').then((m) => m.LoginComponent),
  },
  {
    path: 'agente/consola',
    canActivate: [agentGuard],
    loadComponent: () =>
      import('./pages/agent-console/agent-console.component').then((m) => m.AgentConsoleComponent),
  },

  // Llamante: marca llamadas desde el navegador y habla por el micrófono
  {
    path: 'llamante/login',
    data: { role: 'caller' },
    loadComponent: () => import('./pages/login/login.component').then((m) => m.LoginComponent),
  },
  {
    path: 'llamante/consola',
    canActivate: [callerGuard],
    loadComponent: () => import('./pages/caller-console/caller-console.component').then((m) => m.CallerConsoleComponent),
  },

  { path: '**', redirectTo: 'agente/login' },
];
