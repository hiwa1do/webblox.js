// Install before WasmPlayer so input cleanup runs before the engine's listeners.
// Camera modes, sensitivity and key bindings remain controlled by Roblox.
export function installGameControls(canvas) {
  if (!canvas || canvas.dataset.webbloxControls) return;
  canvas.dataset.webbloxControls = "true";
  const doc = canvas.ownerDocument;
  const win = doc.defaultView;
  const listeners = [];
  const buttons = new Map();
  const keys = new Map();
  const synthetic = new WeakSet();
  let rightHeld = false;
  let holdLock = false;
  let blockedHold = false;
  let generation = 0;
  let hadLock = doc.pointerLockElement === canvas;
  let requestedUnlock = false;
  let lastMouse = {};
  const originalLock = canvas.requestPointerLock;
  const lockDescriptor = Object.getOwnPropertyDescriptor(canvas, "requestPointerLock");

  function on(target, name, callback, options = true) {
    target.addEventListener(name, callback, options);
    listeners.push(() => target.removeEventListener(name, callback, options));
  }
  function editable(target) {
    return !!target?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"])');
  }
  function inGame(event) {
    return !editable(event.target) &&
      (event.target === canvas || doc.activeElement === canvas || doc.pointerLockElement === canvas);
  }
  function exitLock() {
    if (doc.pointerLockElement === canvas && doc.exitPointerLock) {
      requestedUnlock = true;
      doc.exitPointerLock();
    }
  }
  function newGesture() {
    blockedHold = false;
    if (!rightHeld) holdLock = false;
  }
  function mouseOptions(button, event = lastMouse) {
    let mask = 0;
    for (const pressed of buttons.keys()) mask |= [1, 4, 2, 8, 16][pressed] || 0;
    return {
      bubbles: true, cancelable: true, view: win, button, buttons: mask,
      clientX: event.clientX || 0, clientY: event.clientY || 0,
      screenX: event.screenX || 0, screenY: event.screenY || 0,
      ctrlKey: !!event.ctrlKey, shiftKey: !!event.shiftKey,
      altKey: !!event.altKey, metaKey: !!event.metaKey
    };
  }
  function emit(target, event) {
    synthetic.add(event);
    target.dispatchEvent(event);
  }
  function endRight() {
    rightHeld = false;
    generation++;
    if (holdLock) {
      // Discard late/deferred requests from the drag we just finished.
      blockedHold = true;
      exitLock();
    }
  }
  function releaseButton(button, event) {
    if (!buttons.has(button)) return;
    buttons.delete(button);
    if (button === 2) endRight();
    emit(canvas, new win.MouseEvent("mouseup", mouseOptions(button, event)));
  }
  function releaseKeys() {
    const held = [...keys.values()];
    keys.clear();
    for (const { target, options } of held) {
      emit(target, new win.KeyboardEvent("keyup", { ...options,
        repeat: false, ctrlKey: false, shiftKey: false, altKey: false, metaKey: false }));
    }
  }
  function reset() {
    for (const button of [...buttons.keys()]) releaseButton(button);
    releaseKeys();
    endRight();
    exitLock();
  }

  if (originalLock) {
    canvas.requestPointerLock = function(...args) {
      if (blockedHold && !rightHeld) return Promise.resolve();
      const requestGeneration = generation;
      const temporary = rightHeld && !doc.pointerLockElement;
      if (temporary) holdLock = true;
      const result = originalLock.apply(canvas, args);
      // Pointer lock is asynchronous. A quick click can release before it arrives.
      result?.then(() => {
        if (temporary && holdLock && requestGeneration !== generation && !rightHeld) exitLock();
      }, () => {});
      return result;
    };
  }

  on(win, "mousedown", event => {
    if (synthetic.has(event) || event.target !== canvas) return;
    lastMouse = event;
    buttons.set(event.button, true);
    canvas.focus({ preventScroll: true });
    newGesture();
    if (event.button === 2) {
      rightHeld = true;
      generation++;
      holdLock = doc.pointerLockElement !== canvas;
    }
  });
  on(win, "mouseup", event => {
    if (synthetic.has(event) || !buttons.has(event.button)) return;
    lastMouse = event;
    if (event.target !== canvas) {
      // The engine listens on its canvas; deliver releases received elsewhere
      // exactly once, including releases after dragging outside the canvas.
      event.stopImmediatePropagation();
      releaseButton(event.button, event);
    } else {
      buttons.delete(event.button);
      if (event.button === 2) endRight();
    }
  });
  on(win, "mousemove", event => {
    if (synthetic.has(event)) return;
    lastMouse = event;
    for (const button of [...buttons.keys()]) {
      if (!(event.buttons & ([1, 4, 2, 8, 16][button] || 0))) releaseButton(button, event);
    }
  });
  on(canvas, "pointerdown", event => {
    if (event.pointerType === "mouse") {
      try { canvas.setPointerCapture(event.pointerId); } catch {}
    }
  });
  on(canvas, "pointercancel", reset);
  on(canvas, "contextmenu", event => event.preventDefault());
  on(canvas, "wheel", event => {
    newGesture();
    event.preventDefault();
  }, { capture: true, passive: false });
  on(doc, "pointerlockchange", () => {
    const locked = doc.pointerLockElement === canvas;
    const lostLock = hadLock && !locked;
    hadLock = locked;
    const expected = requestedUnlock;
    if (locked || lostLock) requestedUnlock = false;
    if (lostLock && !expected) {
      // Browsers may consume Escape without delivering its keydown to the game.
      reset();
    }
    if (doc.pointerLockElement === canvas && holdLock && !rightHeld) exitLock();
    else if (doc.pointerLockElement !== canvas && !rightHeld) holdLock = false;
  });
  on(win, "keydown", event => {
    if (synthetic.has(event) || !inGame(event)) return;
    if (event.key === "Escape") {
      reset();
      return;
    }
    newGesture();
    keys.set(event.code || event.key, { target: event.target, options: {
      key: event.key, code: event.code, keyCode: event.keyCode, charCode: event.charCode,
      location: event.location, bubbles: true, cancelable: true, view: win
    }});
    if ([" ", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Tab"].includes(event.key)) {
      event.preventDefault();
    }
  });
  on(win, "keyup", event => {
    if (synthetic.has(event)) return;
    const id = event.code || event.key;
    const held = keys.get(id);
    if (!held) return;
    keys.delete(id);
    if (event.target !== held.target) {
      event.stopImmediatePropagation();
      emit(held.target, new win.KeyboardEvent("keyup", { ...held.options,
        ctrlKey: event.ctrlKey, shiftKey: event.shiftKey, altKey: event.altKey, metaKey: event.metaKey }));
    }
  });
  on(win, "blur", event => { if (event.target === win) reset(); });
  on(doc, "visibilitychange", () => { if (doc.hidden) reset(); });
  on(doc, "focusin", event => { if (editable(event.target)) reset(); });
  on(win, "pagehide", reset);

  return () => {
    reset();
    for (const remove of listeners) remove();
    if (lockDescriptor) Object.defineProperty(canvas, "requestPointerLock", lockDescriptor);
    else delete canvas.requestPointerLock;
    delete canvas.dataset.webbloxControls;
  };
}
