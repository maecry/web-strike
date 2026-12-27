/// <reference types="vite/client" />

type AppState = 'menu' | 'lobby' | 'loading' | 'match' | 'error';

interface Window {
  __appState?: AppState;
  __bootstrap?: { map: unknown; weapons: unknown; manifest: unknown };
  __lobbyDebug?: {
    knife: () => string;
    setKnife: (id: string) => void;
  };
}
