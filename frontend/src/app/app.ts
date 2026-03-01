import { Component, OnInit, inject } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { ImageUrlService } from './core/services/image-url.service';

/**
 * App shell – renders the active route.
 * MSAL redirect handling is done inside AuthService.initialize().
 *
 * Responsibilities:
 * 1) Inject the n2q-image-base <meta> tag so the pre-Angular splash script
 *    in index.html can resolve the correct backend image origin.
 *
 * NOTE: The splash is hidden by MapComponent once the first traffic snapshot
 * arrives (i.e. right before aircraft appear on the map). The 10-second safety
 * timeout in index.html ensures the splash always disappears even if traffic
 * polling fails.
 */
@Component({
  selector:    'app-root',
  standalone:  true,
  imports:     [RouterOutlet],
  template:    `<router-outlet />`,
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

  ngOnInit(): void {
    // Publish the image base URL so the splash img src resolves correctly.
    this._imageUrl.injectMetaTag();
  }
}
