import { Component, OnInit, inject } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { ImageUrlService } from './core/services/image-url.service';
import { NavbarComponent } from './shared/components/navbar/navbar.component';

/**
 * App shell – renders the global navbar and the active route.
 */
@Component({
  selector:    'app-root',
  standalone:  true,
  imports:     [RouterOutlet, NavbarComponent],
  template: `
    <app-navbar />
    <main class="app-main">
      <router-outlet />
    </main>
  `,
  styles: [`
    :host {
      display: block;
      width:   100%;
      height:  100%;
    }
    .app-main {
      /* offset for the fixed navbar height */
      padding-top: 48px;
      width: 100%;
      height: 100%;
    }
  `],
})
export class App implements OnInit {
  private readonly _imageUrl = inject(ImageUrlService);

  ngOnInit(): void {
    this._imageUrl.injectMetaTag();
  }
}
