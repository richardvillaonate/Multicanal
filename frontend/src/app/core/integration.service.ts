import { Injectable, inject, signal } from '@angular/core';
import { ApiService } from './api.service';
import { IntegrationStatus } from './models';

/** Estado de la integración telefónica compartido por el menú lateral y la pantalla de proveedores. */
@Injectable({ providedIn: 'root' })
export class IntegrationService {
  private readonly api = inject(ApiService);
  readonly status = signal<IntegrationStatus | null>(null);

  refresh() {
    this.api.integrationStatus().subscribe({ next: (s) => this.status.set(s), error: () => undefined });
  }
}
