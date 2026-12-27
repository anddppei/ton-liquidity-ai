/// <reference types="vite/client" />

interface Window {
  Telegram?: {
    WebApp?: {
      ready(): void;
      expand(): void;
      colorScheme?: "light" | "dark";
      initDataUnsafe?: { user?: { id?: number; username?: string } };
    };
  };
}