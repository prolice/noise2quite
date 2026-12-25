import { Component } from '@angular/core';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { beforeEach, describe, expect, it } from 'vitest';
import { BarMenuComponent, BarMenus } from './bar-menu.component';

@Component({
  standalone: true, imports: [BarMenuComponent],
  template: `<header class="topbar">
    <app-bar-menu name="a" label="First"><button role="menuitem" id="go">Go</button><button role="menuitemcheckbox" id="check">Check</button></app-bar-menu>
    <app-bar-menu name="b" label="Second"><button role="menuitem">Other</button></app-bar-menu></header><p id="map"></p>`,
})
class Host {}

describe('a menu of the bar', () => {
  let page: ComponentFixture<Host>, menus: BarMenus;
  const $ = (s: string) => page.nativeElement.querySelector(s) as HTMLElement;
  const buttons = () => [...page.nativeElement.querySelectorAll('.bm__button')] as HTMLElement[];
  const see = () => page.detectChanges();

  beforeEach(() => {
    page = TestBed.createComponent(Host); menus = TestBed.inject(BarMenus);
    document.body.append(page.nativeElement); see();
    buttons()[0].click(); see();
  });

  it('opens on a click, one at a time', () => {
    expect($('#go')).toBeTruthy();
    buttons()[1].click(); see();
    expect($('#go')).toBeNull();
    expect(buttons()[1].getAttribute('aria-expanded')).toBe('true');
  });

  it('closes after an action, not after a check box', () => {
    $('#check').click(); see();
    expect($('#check')).toBeTruthy();
    $('#go').click(); see();
    expect($('#go')).toBeNull();
  });

  it('closes with Escape, and gives the focus back', () => {
    $('#go').focus();
    $('#go').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); see();
    expect($('#go')).toBeNull();
    expect(document.activeElement).toBe(buttons()[0]);
  });

  it('closes on a click on the map', () => {
    $('#map').dispatchEvent(new Event('pointerdown', { bubbles: true })); see();
    expect(menus.open()).toBeNull();
  });
});
