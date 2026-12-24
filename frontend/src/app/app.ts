import { Component, OnInit, inject } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { ProfileThemeService } from './core/theme.service';
import { ImageUrlService } from './core/services/image-url.service';

/**
 * App shell — renders only the router outlet.
 *
 * Navigation is provided by each feature's own topbar:
 *  - /map  → header.topbar (the one and only navigation bar per design)
 *  - /account, /admin → embedded back-navigation within each view
 *
 * The legacy nav.navbar (NavbarComponent) has been removed in favour of
 * the map component's header.topbar which now hosts brand + auth controls.
 */
@Component({
  selector:    'app-root',
  standalone:  true,
  imports:     [RouterOutlet],
  template: `<router-outlet></router-outlet>`,
  styles: [`
    :host {
      display: block;
      width:   100%;
      height:  100%;
    }
  `],
})
export class App implements OnInit {
  private readonly _imageUrl = inject(ImageUrlService);
  private readonly _theme    = inject(ProfileThemeService);

  ngOnInit(): void {
    this._imageUrl.injectMetaTag();
  }
}
