import app from "../worker.js";

// Return the Web Response directly so large engine downloads remain streamed.
// The WebSocket relay runs externally; Vercel only serves the HTTP application.
export default {
  fetch(request) {
    return app.fetch(request, { localRelay: false });
  }
};
