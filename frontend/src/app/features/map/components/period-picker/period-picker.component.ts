import { ChangeDetectionStrategy, Component, OnInit, computed, inject, output, signal } from '@angular/core';
import { AuthService } from '../../../../core/auth/auth.service';
import { HistoryDay } from '../../../../core/models/history.models';
import { dayLabel } from '../../services/airport-time';
import { TrackHistoryService, WHOLE_DAY } from '../../services/track-history.service';

/** Chooses the past day and hours to load, for the tracks and for the replay. */
@Component({
  selector: 'app-period-picker',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './period-picker.component.html',
  styleUrl: './period-picker.component.scss',
})
export class PeriodPickerComponent implements OnInit {
  readonly done   = output<void>();
  readonly signIn = output<void>();

  readonly history  = inject(TrackHistoryService);
  readonly signedIn = inject(AuthService).isLoggedIn;

  readonly picked = signal<string | null>(null);
  readonly from   = signal(WHOLE_DAY.from);
  readonly to     = signal(WHOLE_DAY.to);

  /** The days by week, Monday first, with empty cells before the oldest one. */
  readonly calendar = computed<(HistoryDay | null)[]>(() => {
    const days = [...this.history.days()?.days ?? []].reverse();
    if (!days.length) return [];
    const before = (new Date(`${days[0].date}T00:00Z`).getUTCDay() + 6) % 7;
    return [...Array<null>(before).fill(null), ...days];
  });

  ngOnInit(): void {
    const p = this.history.period();
    this.picked.set(p?.date ?? null);
    this.from.set(p?.from ?? WHOLE_DAY.from);
    this.to.set(p?.to ?? WHOLE_DAY.to);
  }

  load(): void {
    const date = this.picked();
    if (!date || !this.from() || !this.to()) return;
    this.history.load({ date, from: this.from(), to: this.to() });
    this.done.emit();
  }

  dayTitle(d: HistoryDay): string {
    return d.recorded === 0 ? `${dayLabel(d.date)}: no data`
      : `${dayLabel(d.date)}: ${d.tracks} flights` + (d.recorded < 1 ? `, ${Math.round(d.recorded * 100)}% of the day recorded` : '');
  }
}
