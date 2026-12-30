import { ChangeDetectionStrategy, Component } from '@angular/core';
import { TextPipe, tr } from '../../core/i18n/i18n';
import { PageHeaderComponent } from '../../shared/components/page-header.component';
import { WhichAircraftComponent } from './which-aircraft.component';

/** "Which aircraft was that?" alone in a page, for a link. On the map it is a window. */
@Component({
  selector: 'app-which-aircraft-page',
  standalone: true,
  imports: [WhichAircraftComponent, PageHeaderComponent, TextPipe],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<app-page-header/><main><h1>{{ 'Which aircraft was that?' | t }}</h1>
    <p>{{ 'Give a place and a time: the site looks for the aircraft that flew there, and computes how loud each one was.' | t }}</p><app-which-aircraft/></main>`,
  styleUrl: '../../shared/components/feature-page.scss',
})
export class WhichAircraftPageComponent { constructor() { document.title = `${tr('Which aircraft was that?')} – Noise2Quite`; } }
