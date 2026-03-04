/**
 * test-setup.ts — vitest global setup for Angular specs that use TestBed.
 *
 * Called via vitest.config.ts `setupFiles` BEFORE each test file runs.
 * Initialises the Angular test environment once so TestBed.configureTestingModule
 * can be called in any spec without the "Need to call TestBed.initTestEnvironment
 * first" error.
 *
 * '@angular/compiler' must be imported here (before any Angular test helpers)
 * to satisfy the JIT requirement used by @angular/common's PlatformLocation.
 */
import '@angular/compiler';
import { getTestBed } from '@angular/core/testing';
import {
  BrowserTestingModule,
  platformBrowserTesting,
} from '@angular/platform-browser/testing';

getTestBed().initTestEnvironment(
  BrowserTestingModule,
  platformBrowserTesting(),
  { teardown: { destroyAfterEach: true } },
);
