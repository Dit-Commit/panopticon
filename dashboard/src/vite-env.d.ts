/// <reference types="vite/client" />

interface ImportMetaEnv {
  /**
   * Login page demo buttons ("Explore as analyst / reviewer"). On unless this is 'off'.
   * Production builds set VITE_DEMO_LOGIN=off and their own DASHBOARD_USERS.
   */
  readonly VITE_DEMO_LOGIN?: string;
}
