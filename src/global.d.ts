import type { DrawerApi } from '@shared/types';

declare global {
  interface Window {
    drawerApi: DrawerApi;
  }
}

export {};
