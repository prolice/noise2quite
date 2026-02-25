import { Component } from '@angular/core';
import { RouterOutlet } from '@angular/router';

/**
 * App shell – renders the active route.
 * MSAL redirect handling is done inside AuthService.initialize().
 */
@Component({
  selector: 'app-root',
  standalone: true,
  imports: [RouterOutlet],
  template: `<router-outlet />`,
  styles: [`
    :host {
      display: block;
      width: 100%;
      height: 100%;
    }
  `],
})
export class App {}
