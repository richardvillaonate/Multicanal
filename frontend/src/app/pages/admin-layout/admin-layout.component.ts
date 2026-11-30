import { Component, OnInit, inject } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { AuthService } from '../../core/auth.service';
import { IconComponent } from '../../core/icon.component';
import { IntegrationService } from '../../core/integration.service';

@Component({
  selector: 'app-admin-layout',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, IconComponent],
  template: `
    <div class="shell">
      <aside class="side">
        <a class="logo" routerLink="/admin/monitoreo"><img src="logo.webp" alt="Multicanal" /></a>

        <nav>
          <a routerLink="/admin/monitoreo" routerLinkActive="active"><app-icon name="monitor" /><span>Monitoreo</span></a>
          <a routerLink="/admin/agentes" routerLinkActive="active"><app-icon name="users" /><span>Agentes</span></a>
          <a routerLink="/admin/llamantes" routerLinkActive="active"><app-icon name="phone" /><span>Llamantes</span></a>
          <a routerLink="/admin/campanas" routerLinkActive="active"><app-icon name="target" /><span>Campañas</span></a>
          <a routerLink="/admin/productos" routerLinkActive="active"><app-icon name="tag" /><span>Productos</span></a>
          <a routerLink="/admin/ia" routerLinkActive="active"><app-icon name="sparkles" /><span>Agente IA</span></a>
          <a routerLink="/admin/proveedores" routerLinkActive="active"><app-icon name="plug" /><span>Proveedores</span></a>
        </nav>

        <div class="foot">
          @if (status(); as s) {
            <a class="provider" routerLink="/admin/proveedores" [class.bad]="!s.ready" title="Proveedor telefónico activo: clic para administrarlos">
              <span class="label">Proveedor telefónico</span>
              <strong>{{ s.activeName ?? s.active }}</strong>
              @if (!s.ready) { <span class="warn">configuración incompleta</span> }
            </a>
          }
          <button class="logout" (click)="logout()"><app-icon name="logout" [size]="16" /><span>Cerrar sesión</span></button>
        </div>
      </aside>

      <main><router-outlet /></main>
    </div>
  `,
  styles: `
    .shell { display: grid; grid-template-columns: 248px minmax(0, 1fr); min-height: 100vh; }

    .side {
      position: sticky;
      top: 0;
      height: 100vh;
      display: flex;
      flex-direction: column;
      gap: 28px;
      padding: 22px 16px;
      color: #c8d6ea;
      background:
        radial-gradient(420px 260px at -10% -5%, rgba(56, 208, 255, 0.16), transparent 70%),
        linear-gradient(180deg, var(--navy-900), var(--navy-950));
    }
    .logo { display: block; padding: 4px 8px; }
    .logo img { width: 100%; max-width: 170px; height: auto; display: block; }

    nav { display: flex; flex-direction: column; gap: 4px; }
    nav a {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 11px 14px;
      border-radius: 12px;
      color: #aebfd8;
      text-decoration: none;
      font-weight: 550;
      transition: background 0.15s, color 0.15s;
    }
    nav a:hover { background: rgba(255, 255, 255, 0.06); color: #fff; }
    nav a.active {
      background: linear-gradient(90deg, rgba(47, 139, 255, 0.28), rgba(47, 139, 255, 0.08));
      color: #fff;
      box-shadow: inset 3px 0 0 var(--accent);
    }

    .foot { margin-top: auto; display: flex; flex-direction: column; gap: 12px; }
    .provider {
      padding: 12px 14px;
      border-radius: 12px;
      background: rgba(255, 255, 255, 0.06);
      border: 1px solid rgba(255, 255, 255, 0.08);
      display: flex;
      flex-direction: column;
      gap: 2px;
    }
    a.provider { text-decoration: none; color: inherit; transition: background 0.15s; }
    a.provider:hover { background: rgba(255, 255, 255, 0.1); }
    .provider .label { font-size: 11px; text-transform: uppercase; letter-spacing: 0.06em; color: #8da2c0; }
    .provider strong { font-family: var(--font-display); font-size: 15px; color: #fff; text-transform: capitalize; }
    .provider .warn { font-size: 12px; color: #ffb4ac; }
    .provider.bad { border-color: rgba(255, 120, 108, 0.45); background: rgba(192, 53, 43, 0.18); }

    .logout {
      display: flex;
      align-items: center;
      gap: 10px;
      width: 100%;
      justify-content: flex-start;
      background: transparent;
      border-color: rgba(255, 255, 255, 0.14);
      color: #c8d6ea;
    }
    .logout:hover:not(:disabled) { background: rgba(255, 255, 255, 0.08); border-color: rgba(255, 255, 255, 0.28); color: #fff; }

    main { padding: 28px 32px 56px; min-width: 0; max-width: 1560px; width: 100%; }

    @media (max-width: 960px) {
      .shell { grid-template-columns: 1fr; }
      .side { position: static; height: auto; flex-direction: row; align-items: center; flex-wrap: wrap; gap: 12px 20px; padding: 12px 16px; }
      .logo img { max-width: 120px; }
      nav { flex-direction: row; }
      nav a { padding: 8px 12px; }
      nav a.active { box-shadow: inset 0 -3px 0 var(--accent); }
      .foot { margin: 0 0 0 auto; flex-direction: row; align-items: center; }
      .provider .label, .provider .warn { display: none; }
      .logout span { display: none; }
      .logout { width: auto; }
      main { padding: 20px 16px 48px; }
    }
  `,
})
export class AdminLayoutComponent implements OnInit {
  private readonly auth = inject(AuthService);
  private readonly integration = inject(IntegrationService);
  readonly status = this.integration.status;

  ngOnInit() {
    this.integration.refresh();
  }

  logout() {
    this.auth.logout('admin');
  }
}
