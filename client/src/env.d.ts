/// <reference types="vite/client" />

type AppState = 'menu' | 'lobby' | 'loading' | 'match' | 'error';

interface Window {
  __appState?: AppState;
  __bootstrap?: { map: unknown; weapons: unknown; manifest: unknown; mapId?: string };
  __lobbyDebug?: {
    knife: () => string;
    setKnife: (id: string) => void;
  };
  __voteDebug?: {
    state: () => { open: boolean; lastMap: string; winner?: string; votes: { playerId: number; map: string }[] } | null;
    lastResult: () => { winner: string; maps: { id: string; name: string }[] } | null;
  };
}
