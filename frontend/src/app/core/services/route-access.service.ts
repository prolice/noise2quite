import { HttpClient } from '@angular/common/http';
import { Injectable, computed, effect, inject, signal, untracked } from '@angular/core';
import { environment } from '../../../environments/environment';
import { AuthService } from '../auth/auth.service';
import { RouteProofState } from '../models/route-proof.models';

/**
 * May this account see how the flights followed the published routes? Only once it has handed in the official charts
 * of the airport, or when it receives the routes anyway. Asked again when the person signs in or out.
 */
@Injectable({ providedIn: 'root' })
export class RouteAccessService {
  private readonly http = inject(HttpClient);
  private readonly auth = inject(AuthService);

  /** Premium and above: the account may open the check by handing in the charts. */
  readonly permitted = computed(() => this.auth.hasPermission('Feature.CheckAirportRoutes'));
  private readonly state = signal<RouteProofState | null>(null);
  readonly granted = computed(() => this.permitted() && this.state()?.granted === true);
  /** The account could have it and has not: the charts are asked for and not all handed in. */
  readonly offered = computed(() => this.permitted() && this.state()?.open === true && !this.state()!.granted);

  constructor() {
    effect(() => { this.permitted(); untracked(() => this.refresh()); });
  }

  /** Also after a chart was handed in or the receipts were erased. */
  refresh(): void {
    this.state.set(null);
    if (!this.permitted()) return;
    this.http.get<RouteProofState>(`${environment.apiBaseUrl}/api/user/route-proof`).subscribe({ next: s => this.state.set(s), error: () => this.state.set(null) });
  }
}
