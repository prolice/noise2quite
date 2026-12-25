import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { afterEach, expect, it } from 'vitest';
import { ModalFocusDirective } from './modal-focus.directive';

@Component({ standalone: true, imports: [ModalFocusDirective],
  template: `<button id="opens">Open</button>@if (open()) { <div id="box" appModalFocus (escape)="open.set(false)" aria-modal="true"><button id="one">1</button><button id="two">2</button></div> }` })
class Host { readonly open = signal(false); }

const at = () => document.activeElement?.id;
const key = (k: string, shiftKey = false) => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: k, shiftKey, bubbles: true, cancelable: true }));
afterEach(() => { document.body.innerHTML = ''; });

it('takes the focus, keeps Tab inside, and gives it back on Escape', () => {
  const real = Element.prototype.getClientRects;
  Element.prototype.getClientRects = () => [{}] as unknown as DOMRectList;   // no layout in the tests
  const f = TestBed.createComponent(Host);
  document.body.appendChild(f.nativeElement);
  f.detectChanges();
  document.getElementById('opens')!.focus();
  f.componentInstance.open.set(true); f.detectChanges();
  expect(at()).toBe('box');
  document.getElementById('two')!.focus();
  key('Tab'); expect(at()).toBe('one');
  key('Tab', true); expect(at()).toBe('two');
  key('Escape'); f.detectChanges();
  expect(document.getElementById('box')).toBeNull();
  expect(at()).toBe('opens');
  Element.prototype.getClientRects = real;
});
