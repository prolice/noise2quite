import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TextPipe, tr } from '../../core/i18n/i18n';
import { PageHeaderComponent } from '../../shared/components/page-header.component';
import { ForecastComponent } from './forecast.component';

/** The forecast alone in a page, for a link. On the map it is a window. */
@Component({
  selector: 'app-forecast-page',
  standalone: true,
  imports: [ForecastComponent, PageHeaderComponent, TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<app-page-header/><main><h1>{{ 'Noise forecast' | t }}</h1>
    <p>{{ 'How many aircraft each station should hear, from the usual traffic and the wind expected.' | t }}</p><app-forecast/></main>`,
  styleUrl: '../../shared/components/feature-page.scss',
})
export class ForecastPageComponent { constructor() { document.title = `${tr('Noise forecast')} – Noise2Quite`; } }
