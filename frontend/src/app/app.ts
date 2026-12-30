import { Component, OnInit, inject, ChangeDetectionStrategy } from '@angular/core';
import { NavigationEnd, Router, RouterOutlet } from '@angular/router';
import { filter, take } from 'rxjs';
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
  changeDetection: ChangeDetectionStrategy.Eager,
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

  private readonly _router   = inject(Router);

  ngOnInit(): void {
    this._imageUrl.injectMetaTag();
    // The map hides the splash screen itself, once it has its traffic; the other pages wait for nothing.
    this._router.events.pipe(filter(e => e instanceof NavigationEnd), take(1)).subscribe(e => {
      if (!e.urlAfterRedirects.startsWith('/map')) (window as { n2qHideSplash?: () => void }).n2qHideSplash?.();
    });
  }
}
