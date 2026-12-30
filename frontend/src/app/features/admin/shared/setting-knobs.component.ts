import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { FeatureSettings, SettingKnob } from '../../../core/models/setting.models';
import { KnobText } from './setting-lab';
import { TextPipe } from '../../../core/i18n/i18n';

/** The sliders of a function, by group. A mark on each shows the value in use. */
@Component({
  selector: 'app-setting-knobs',
  standalone: true,
  imports: [TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @for (g of groups(); track g.name) {
      <fieldset><legend>{{ g.name }}</legend>
        @for (k of g.knobs; track k.name) {
          @let v = value()[k.name]; @let t = texts()[k.name];
          <div class="knob" [class.is-changed]="v !== used()[k.name]" [class.is-picked]="k.name === picked()">
            <div class="top"><label [attr.for]="'k-' + k.name">{{ t.label }}</label>
              <input type="number" [min]="shown(k, k.min)" [max]="shown(k, k.max)" [step]="shown(k, k.step)" [value]="shown(k, v)" (change)="type(k, $any($event.target))" [attr.aria-label]="'{0}, exact value' | t:t.label"><span>{{ t.percent ? '%' : t.unit }}</span></div>
            <div class="rail"><i [style.--at]="at(k, used()[k.name]) / 100" [title]="(('In use: {0}' | t:(shown(k, used()[k.name]))))"></i>
              <input type="range" [id]="'k-' + k.name" [min]="k.min" [max]="k.max" [step]="k.step" [value]="v" [style.--at]="at(k, v) + '%'" (input)="change.emit({ name: k.name, value: +$any($event.target).value })" (focus)="pick.emit(k.name)" (pointerdown)="pick.emit(k.name)"></div>
            <small>{{ t.about }}</small>
          </div>
        }
      </fieldset>
    }`,
  styles: `
    :host { display: block; } fieldset { min-width: 0; margin: 0 0 1.2rem; padding: 0; border: 0; } legend { padding: 0; margin-bottom: .5rem; font-size: .92rem; font-weight: 700; }
    .knob { margin: 0 -.6rem .3rem; padding: .5rem .6rem; border: 1px solid transparent; border-radius: 10px; font-size: .84rem; }
    .is-picked { border-color: var(--line); background: var(--over); }
    .top { display: flex; align-items: center; gap: .4rem; } label { flex: 1; font-weight: 600; } .top span { min-width: 1.9rem; color: var(--soft); font-size: .78rem; }
    .top input { width: 5.4rem; height: 30px; padding: 0 .4rem; border: 1px solid var(--line); border-radius: 7px; background: var(--card); color: var(--ink); font: inherit; font-variant-numeric: tabular-nums; text-align: right; }
    .is-changed .top input { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); font-weight: 700; }
    small { display: block; color: var(--soft); font-size: .78rem; line-height: 1.4; }
    .rail { position: relative; } .rail i { position: absolute; top: 2px; left: calc(9px + (100% - 18px) * var(--at)); width: 3px; height: 20px; margin-left: -1.5px; border-radius: 2px; background: var(--ink); opacity: .55; pointer-events: none; }
    .rail input { width: 100%; height: 24px; margin: 0; appearance: none; background: none; cursor: pointer; }
    .rail input::-webkit-slider-runnable-track { height: 6px; border-radius: 3px; background: linear-gradient(90deg, var(--accent) var(--at), var(--line) var(--at)); }
    .rail input::-webkit-slider-thumb { appearance: none; width: 18px; height: 18px; margin-top: -6px; border: 3px solid var(--card); border-radius: 50%; background: var(--accent); box-shadow: 0 1px 5px rgba(15, 23, 42, .45); }
    .rail input::-moz-range-track { height: 6px; border-radius: 3px; background: var(--line); } .rail input::-moz-range-progress { height: 6px; border-radius: 3px; background: var(--accent); }
    .rail input::-moz-range-thumb { width: 13px; height: 13px; border: 3px solid var(--card); border-radius: 50%; background: var(--accent); }
    :focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }`,
})
export class SettingKnobsComponent {
  readonly knobs  = input.required<SettingKnob[]>();
  readonly texts  = input.required<Record<string, KnobText>>();
  readonly value  = input.required<FeatureSettings>();
  readonly used   = input.required<FeatureSettings>();
  readonly picked = input<string | null>(null);
  readonly change = output<{ name: string; value: number }>();
  readonly pick   = output<string>();

  readonly groups = computed(() => {
    const known = this.knobs().filter(k => this.texts()[k.name]);
    return [...new Set(known.map(k => this.texts()[k.name].group))].map(name => ({ name, knobs: known.filter(k => this.texts()[k.name].group === name) }));
  });
  readonly at    = (k: SettingKnob, v: number) => 100 * (v - k.min) / (k.max - k.min);
  readonly shown = (k: SettingKnob, v: number) => +(this.texts()[k.name].percent ? v * 100 : v).toFixed(2);

  /** What is typed is brought to a value that the slider can have. */
  type(k: SettingKnob, field: HTMLInputElement): void {
    const typed = +field.value / (this.texts()[k.name].percent ? 100 : 1);
    if (field.value.trim() && Number.isFinite(typed)) this.change.emit({ name: k.name, value: +Math.max(k.min, Math.min(k.max, k.min + Math.round((typed - k.min) / k.step) * k.step)).toFixed(4) });
    else field.value = String(this.shown(k, this.value()[k.name]));
  }
}
