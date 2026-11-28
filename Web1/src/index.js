export { PokerRoom } from './room.js';

function generateRoomCode() {
  const chars = 'ABCDEFGHJKMNPQRSTUVWXYZ'; // Unambiguous uppercase letters
  const bytes = new Uint8Array(4);
  crypto.getRandomValues(bytes);
  let code = '';
  for (let i = 0; i < 4; i++) {
    code += chars[bytes[i] % chars.length];
  }
  return code;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    // Create a new room and initialize its Durable Object
    if (url.pathname === '/api/rooms' && request.method === 'POST') {
      const body = await request.json().catch(() => ({}));
      const code = generateRoomCode();
      const id = env.POKER_ROOM.idFromName(code);
      const stub = env.POKER_ROOM.get(id);
      await stub.fetch(
        new Request('https://room/init', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code, hostClientId: body.hostClientId || null }),
        })
      );
      return Response.json({ roomCode: code });
    }

    // Check if room exists (for Join or TV View)
    const existsMatch = url.pathname.match(/^\/api\/rooms\/([A-Za-z0-9]{4})\/exists$/);
    if (existsMatch) {
      const code = existsMatch[1].toUpperCase();
      const id = env.POKER_ROOM.idFromName(code);
      const stub = env.POKER_ROOM.get(id);
      return stub.fetch(new Request('https://room/exists'));
    }

    // WebSocket connection to room
    const wsMatch = url.pathname.match(/^\/api\/rooms\/([A-Za-z0-9]{4})\/ws$/);
    if (wsMatch) {
      const code = wsMatch[1].toUpperCase();
      const id = env.POKER_ROOM.idFromName(code);
      const stub = env.POKER_ROOM.get(id);
      const forwardUrl = new URL(request.url);
      forwardUrl.searchParams.set('code', code);
      return stub.fetch(new Request(forwardUrl.toString(), request));
    }

    // Serve static frontend assets
    return env.ASSETS.fetch(request);
  },
};
