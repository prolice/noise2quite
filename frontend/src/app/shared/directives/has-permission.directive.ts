import {
  Directive,
  Input,
  TemplateRef,
  ViewContainerRef,
  inject,
  effect,
  OnDestroy,
} from '@angular/core';
import { AuthService } from '../../core/auth/auth.service';

/**
 * Structural directive that shows or hides an element based on permission.
 *
 * Usage:
 *   <button *appHasPermission="'Feature.CreateVnp'">Create VNP</button>
 *
 * The element is rendered when the current user has the specified permission,
 * and removed from the DOM when they don't.
 */
@Directive({
  selector: '[appHasPermission]',
  standalone: true,
})
export class HasPermissionDirective implements OnDestroy {
  private readonly auth          = inject(AuthService);
  private readonly templateRef   = inject(TemplateRef<unknown>);
  private readonly viewContainer = inject(ViewContainerRef);

  private hasView = false;
  private permissionCode = '';
  private effectRef;

  @Input()
  set appHasPermission(code: string) {
    this.permissionCode = code;
    this.updateView();
  }

  constructor() {
    // React to permission changes (e.g. after login/logout)
    const authRef = this.auth;
    this.effectRef = effect(() => {
      // Reading the signal triggers re-evaluation
      authRef.permissions();
      this.updateView();
    });
  }

  private updateView(): void {
    const shouldShow = this.auth.hasPermission(this.permissionCode);

    if (shouldShow && !this.hasView) {
      this.viewContainer.createEmbeddedView(this.templateRef);
      this.hasView = true;
    } else if (!shouldShow && this.hasView) {
      this.viewContainer.clear();
      this.hasView = false;
    }
  }

  ngOnDestroy(): void {
    this.effectRef.destroy();
  }
}



