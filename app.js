(() => {
  const isTouchDevice =
    Boolean(window.matchMedia && window.matchMedia("(pointer: coarse)").matches) &&
    /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || "");
  let lastRealTouchAt = 0;

  const FAST_PRESET = isTouchDevice
    ? { quality: 36, max_width: 1152, fps: 18 }
    : { quality: 40, max_width: 1280, fps: 30 };

  // DOM elements
  const loginView = document.getElementById("login-view");
  const workspaceView = document.getElementById("workspace-view");
  const connectForm = document.getElementById("connect-form");
  const partnerIdInput = document.getElementById("partner-id");
  const partnerPwInput = document.getElementById("partner-pw");
  const loginError = document.getElementById("login-error");
  const serverStatusPill = document.getElementById("server-status-pill");

  const remoteHostnameEl = document.getElementById("remote-hostname");
  const remoteStatsEl = document.getElementById("remote-stats");
  const monitorSelect = document.getElementById("monitor-select");
  const btnModeToggle = document.getElementById("btn-mode-toggle");
  const btnKbdBar = document.getElementById("btn-kbd-bar");
  const btnClipboard = document.getElementById("btn-clipboard");
  const btnFiles = document.getElementById("btn-files");
  const btnChat = document.getElementById("btn-chat");
  const chatBadge = document.getElementById("chat-badge");
  const btnFullscreen = document.getElementById("btn-fullscreen");
  const btnDisconnect = document.getElementById("btn-disconnect");

  const keyboardDrawer = document.getElementById("keyboard-drawer");
  const liveKbdInput = document.getElementById("live-kbd-input");
  const mobileTextInput = document.getElementById("mobile-text-input");
  const btnSendText = document.getElementById("btn-send-text");
  const btnKeyBksp = document.getElementById("btn-key-bksp");
  const btnKeyEnter = document.getElementById("btn-key-enter");
  const mobOpenKbd = document.getElementById("mob-open-kbd");

  const screenStage = document.getElementById("screen-stage");
  const remoteCanvas = document.getElementById("remote-canvas");
  const ctx = remoteCanvas.getContext("2d", { alpha: false });
  const virtualCursor = document.getElementById("virtual-cursor");
  const waitingOverlay = document.getElementById("waiting-overlay");

  const zoomRange = document.getElementById("zoom-range");
  const zoomLabel = document.getElementById("zoom-label");
  const mobLeftClick = document.getElementById("mob-left-click");
  const mobDblClick = document.getElementById("mob-dbl-click");
  const mobRightClick = document.getElementById("mob-right-click");
  const mobDragToggle = document.getElementById("mob-drag-toggle");
  const mobScrollUp = document.getElementById("mob-scroll-up");
  const mobScrollDown = document.getElementById("mob-scroll-down");

  const chatPanel = document.getElementById("chat-panel");
  const chatMessages = document.getElementById("chat-messages");
  const chatForm = document.getElementById("chat-form");
  const chatInput = document.getElementById("chat-input");

  const filesPanel = document.getElementById("files-panel");
  const filePicker = document.getElementById("file-picker");
  const btnUploadFiles = document.getElementById("btn-upload-files");
  const btnDownloadRemoteFile = document.getElementById("btn-download-remote-file");
  const fileTransferList = document.getElementById("file-transfer-list");

  const clipboardPanel = document.getElementById("clipboard-panel");
  const clipboardTextarea = document.getElementById("clipboard-textarea");
  const btnPushClip = document.getElementById("btn-push-clip");
  const btnPullClip = document.getElementById("btn-pull-clip");

  // Runtime state
  let ws = null;
  let connected = false;
  let currentMonitorIndex = 0;
  let zoomPercent = 100;
  let touchMode = isTouchDevice ? "trackpad" : "direct"; // "trackpad" | "direct"
  let cursorX = 0.5;
  let cursorY = 0.5;
  let isDraggingHold = false;
  let unreadChats = 0;
  let renderingFrame = false;

  // Telemetry counters
  let frameCounter = 0;
  let byteCounter = 0;
  let lastMoveSentAt = 0;

  // Format Partner ID as "123 456 789"
  partnerIdInput.addEventListener("input", () => {
    const digits = partnerIdInput.value.replace(/\D/g, "").slice(0, 9);
    const parts = [];
    if (digits.length > 0) parts.push(digits.slice(0, 3));
    if (digits.length > 3) parts.push(digits.slice(3, 6));
    if (digits.length > 6) parts.push(digits.slice(6, 9));
    partnerIdInput.value = parts.join(" ");
  });

  // Check server health & prefill query params (?id=...&pw=...)
  fetch("/api/info")
    .then((r) => r.json())
    .then((info) => {
      serverStatusPill.textContent = `Server Online (${info.online_hosts} PC ready)`;
    })
    .catch(() => {
      serverStatusPill.textContent = "Relay Ready";
    });

  function detectDeviceName() {
    const ua = navigator.userAgent || "";
    if (/Android/i.test(ua)) return "Android Mobile";
    if (/iPhone|iPad|iPod/i.test(ua)) return "iPhone / iPad";
    if (/Windows/i.test(ua)) return "Windows Computer";
    if (/Mac/i.test(ua)) return "Mac Computer";
    return "Web Controller";
  }

  function showError(msg) {
    loginError.textContent = msg;
    loginError.classList.remove("hidden");
  }

  function clearError() {
    loginError.classList.add("hidden");
  }

  function wsURL() {
    const proto = location.protocol === "https:" ? "wss:" : "ws:";
    return `${proto}//${location.host}/ws/controller`;
  }

  function sendJSON(payload) {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  // Cloud proxy keepalive so idle remote sessions never disconnect
  setInterval(() => {
    sendJSON({ type: "ping" });
  }, 25000);

  function startSession(rawID, password) {
    clearError();
    const cleanID = rawID.replace(/\D/g, "");
    if (cleanID.length !== 9) {
      showError("Please enter a valid 9-digit Partner ID.");
      return;
    }
    if (!password.trim()) {
      showError("Please enter the Partner Password.");
      return;
    }

    const preset = FAST_PRESET;

    if (ws) {
      ws.close();
      ws = null;
    }

    ws = new WebSocket(wsURL());
    ws.binaryType = "arraybuffer";

    ws.onopen = () => {
      sendJSON({
        type: "connect_request",
        host_id: cleanID,
        password: password.trim(),
        device_name: detectDeviceName(),
        quality: preset.quality,
        max_width: preset.max_width,
        fps: preset.fps,
      });
    };

    ws.onmessage = (ev) => {
      if (typeof ev.data === "string") {
        handleControlMessage(JSON.parse(ev.data));
      } else {
        handleBinaryFrame(ev.data);
      }
    };

    ws.onerror = () => {
      if (!connected) {
        showError("Could not reach Relay Server. Check network connection.");
      }
    };

    ws.onclose = () => {
      if (connected) {
        endWorkspace("Disconnected from remote computer.");
      }
    };
  }

  function handleControlMessage(msg) {
    switch (msg.type) {
      case "pong":
        break;

      case "auth_error":
        showError(msg.message || "Authentication failed.");
        if (ws) ws.close();
        break;

      case "auth_ok":
        connected = true;
        if (document.activeElement) {
          document.activeElement.blur?.();
        }
        loginView.classList.remove("active");
        workspaceView.classList.add("active");
        waitingOverlay.classList.remove("hidden");
        remoteHostnameEl.textContent = `${msg.hostname || "Remote PC"} (${msg.host_id || ""})`;
        populateMonitors(msg.monitors || [], 0);
        updateTouchModeUI();
        screenStage.focus();
        break;

      case "host_info":
        if (msg.monitors) {
          populateMonitors(msg.monitors, msg.monitor_index || 0);
        }
        break;

      case "session_ended":
        endWorkspace(msg.message || "Remote session ended.");
        break;

      case "chat":
        appendChat(msg.sender || "Remote PC", msg.message, msg.timestamp, false);
        if (chatPanel.classList.contains("hidden")) {
          unreadChats++;
          chatBadge.textContent = String(unreadChats);
          chatBadge.classList.remove("hidden");
        }
        break;

      case "clipboard_data":
        clipboardTextarea.value = msg.clipboard || "";
        if (msg.clipboard && navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(msg.clipboard).catch(() => {});
        }
        break;

      case "file_complete":
        updateFileStatus(msg.file_id, msg.message || "Delivered!");
        if (autoPasteFileIds.has(msg.file_id)) {
          autoPasteFileIds.delete(msg.file_id);
          sendJSON({ type: "keyboard", action: "combo", key: "ctrl+v" });
        }
        break;

      case "remote_file_chunk":
        handleRemoteFileChunk(msg);
        break;

      case "remote_file_error":
        showTransferNotice(msg.message || "Could not fetch file from Remote PC.");
        break;
    }
  }

  function populateMonitors(monitors, selectedIdx) {
    currentMonitorIndex = selectedIdx;
    monitorSelect.innerHTML = "";
    monitors.forEach((m) => {
      const opt = document.createElement("option");
      opt.value = String(m.index);
      opt.textContent = m.name;
      if (m.index === selectedIdx) opt.selected = true;
      monitorSelect.appendChild(opt);
    });
  }

  async function handleBinaryFrame(buffer) {
    const view = new Uint8Array(buffer);
    if (view.length < 2 || view[0] !== 0x01) return;

    byteCounter += view.length;
    if (renderingFrame) return; // Keep canvas smooth without backlog
    renderingFrame = true;

    try {
      const jpegSlice = view.subarray(1);
      const blob = new Blob([jpegSlice], { type: "image/jpeg" });

      if ("createImageBitmap" in window) {
        const bmp = await createImageBitmap(blob);
        drawFrameToCanvas(bmp.width, bmp.height, bmp);
        bmp.close();
      } else {
        const url = URL.createObjectURL(blob);
        await new Promise((resolve) => {
          const img = new Image();
          img.onload = () => {
            drawFrameToCanvas(img.naturalWidth, img.naturalHeight, img);
            URL.revokeObjectURL(url);
            resolve();
          };
          img.onerror = () => {
            URL.revokeObjectURL(url);
            resolve();
          };
          img.src = url;
        });
      }
      frameCounter++;
      if (!waitingOverlay.classList.contains("hidden")) {
        waitingOverlay.classList.add("hidden");
      }
    } catch (_) {
      // Ignore malformed frame
    } finally {
      renderingFrame = false;
    }
  }

  function drawFrameToCanvas(w, h, source) {
    if (remoteCanvas.width !== w || remoteCanvas.height !== h) {
      remoteCanvas.width = w;
      remoteCanvas.height = h;
      applyCanvasSizing();
    }
    ctx.drawImage(source, 0, 0);
    updateVirtualCursorPosition();
  }

  function applyCanvasSizing() {
    if (!remoteCanvas.width || !remoteCanvas.height) return;
    const stageRect = screenStage.getBoundingClientRect();
    const aspect = remoteCanvas.width / remoteCanvas.height;

    let fitW = stageRect.width;
    let fitH = fitW / aspect;
    if (fitH > stageRect.height) {
      fitH = stageRect.height;
      fitW = fitH * aspect;
    }

    const scale = zoomPercent / 100;
    remoteCanvas.style.width = `${Math.floor(fitW * scale)}px`;
    remoteCanvas.style.height = `${Math.floor(fitH * scale)}px`;
    remoteCanvas.style.maxWidth = zoomPercent > 100 ? "none" : "100%";
    remoteCanvas.style.maxHeight = zoomPercent > 100 ? "none" : "100%";
    updateVirtualCursorPosition();
  }

  window.addEventListener("resize", applyCanvasSizing);

  // Live FPS / Bandwidth meter
  setInterval(() => {
    if (!connected) return;
    const kbps = Math.round(byteCounter / 1024);
    remoteStatsEl.textContent = `${frameCounter} FPS | ${kbps} KB/s`;
    frameCounter = 0;
    byteCounter = 0;
  }, 1000);

  function endWorkspace(reason) {
    connected = false;
    if (ws) {
      ws.close();
      ws = null;
    }
    workspaceView.classList.remove("active");
    loginView.classList.add("active");
    if (reason) showError(reason);
  }

  // Form submit
  connectForm.addEventListener("submit", (e) => {
    e.preventDefault();
    startSession(partnerIdInput.value, partnerPwInput.value);
  });

  btnDisconnect.addEventListener("click", () => {
    endWorkspace("");
  });

  // Monitor switch (always keeps Ultra-Fast stream parameters)
  function pushStreamConfig() {
    sendJSON({
      type: "stream_config",
      monitor_index: Number(monitorSelect.value || 0),
      quality: FAST_PRESET.quality,
      max_width: FAST_PRESET.max_width,
      fps: FAST_PRESET.fps,
    });
  }

  monitorSelect.addEventListener("change", () => {
    pushStreamConfig();
    monitorSelect.blur();
    screenStage.focus();
  });

  // Zoom slider
  zoomRange.addEventListener("input", () => {
    zoomPercent = Number(zoomRange.value);
    zoomLabel.textContent = `${zoomPercent}%`;
    applyCanvasSizing();
  });

  // Fullscreen
  btnFullscreen.addEventListener("click", () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen?.();
    } else {
      document.exitFullscreen?.();
    }
  });

  // Touch Mode Toggle (Trackpad vs Direct Touch)
  function updateTouchModeUI() {
    btnModeToggle.textContent =
      touchMode === "trackpad" ? "Mode: Trackpad" : "Mode: Direct";
    if (touchMode === "trackpad" && isTouchDevice) {
      virtualCursor.classList.remove("hidden");
      updateVirtualCursorPosition();
    } else {
      virtualCursor.classList.add("hidden");
    }
  }

  btnModeToggle.addEventListener("click", () => {
    touchMode = touchMode === "trackpad" ? "direct" : "trackpad";
    updateTouchModeUI();
  });

  function updateVirtualCursorPosition() {
    if (virtualCursor.classList.contains("hidden")) return;
    const w = remoteCanvas.clientWidth || 1;
    const h = remoteCanvas.clientHeight || 1;
    virtualCursor.style.left = `${cursorX * w}px`;
    virtualCursor.style.top = `${cursorY * h}px`;
  }

  // Normalized canvas coordinates helper
  function getNormalizedCoords(clientX, clientY) {
    const rect = remoteCanvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return { x: 0.5, y: 0.5 };
    const x = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const y = Math.min(1, Math.max(0, (clientY - rect.top) / rect.height));
    return { x, y };
  }

  function emitMouse(action, button, x, y, deltaX = 0, deltaY = 0) {
    sendJSON({
      type: "mouse",
      action,
      button,
      x,
      y,
      delta_x: deltaX,
      delta_y: deltaY,
    });
  }

  function buttonName(code) {
    if (code === 2) return "right";
    if (code === 1) return "middle";
    return "left";
  }

  // DESKTOP MOUSE CONTROL (Works on all PCs, including touchscreen Windows laptops!)
  remoteCanvas.addEventListener("contextmenu", (e) => e.preventDefault());

  let moveSettleTimer = null;

  remoteCanvas.addEventListener("mousemove", (e) => {
    if (!connected || performance.now() - lastRealTouchAt < 450) return;
    if (!virtualCursor.classList.contains("hidden")) {
      virtualCursor.classList.add("hidden");
    }
    const pt = getNormalizedCoords(e.clientX, e.clientY);
    cursorX = pt.x;
    cursorY = pt.y;

    // Higher rate while dragging (28ms), lean rate while hovering (45ms) so network queue stays empty!
    const minGap = e.buttons !== 0 ? 28 : 45;
    const now = performance.now();
    if (moveSettleTimer) {
      clearTimeout(moveSettleTimer);
      moveSettleTimer = null;
    }
    if (now - lastMoveSentAt < minGap) {
      moveSettleTimer = setTimeout(() => {
        lastMoveSentAt = performance.now();
        emitMouse("move", "left", cursorX, cursorY);
      }, minGap);
      return;
    }
    lastMoveSentAt = now;
    emitMouse("move", "left", pt.x, pt.y);
  });

  let mouseButtonHeld = null;

  remoteCanvas.addEventListener("mousedown", (e) => {
    if (!connected || performance.now() - lastRealTouchAt < 450) return;
    e.preventDefault();
    if (moveSettleTimer) {
      clearTimeout(moveSettleTimer);
      moveSettleTimer = null;
    }
    if (document.activeElement && document.activeElement !== screenStage) {
      document.activeElement.blur?.();
    }
    screenStage.focus();
    const pt = getNormalizedCoords(e.clientX, e.clientY);
    cursorX = pt.x;
    cursorY = pt.y;
    const btn = buttonName(e.button);
    mouseButtonHeld = btn;
    emitMouse("down", btn, pt.x, pt.y);
  });

  window.addEventListener("mouseup", (e) => {
    if (!connected || performance.now() - lastRealTouchAt < 450) return;
    if (!mouseButtonHeld && e.target !== remoteCanvas) return;
    if (moveSettleTimer) {
      clearTimeout(moveSettleTimer);
      moveSettleTimer = null;
    }
    const pt = getNormalizedCoords(e.clientX, e.clientY);
    const btn = mouseButtonHeld || buttonName(e.button);
    mouseButtonHeld = null;
    emitMouse("up", btn, pt.x, pt.y);
  });

  remoteCanvas.addEventListener("dblclick", (e) => {
    if (!connected || performance.now() - lastRealTouchAt < 450) return;
    e.preventDefault();
    const pt = getNormalizedCoords(e.clientX, e.clientY);
    emitMouse("dblclick", "left", pt.x, pt.y);
  });

  remoteCanvas.addEventListener(
    "wheel",
    (e) => {
      if (!connected) return;
      e.preventDefault();
      const pt = getNormalizedCoords(e.clientX, e.clientY);
      const dy = Math.sign(e.deltaY) * 120;
      const dx = Math.sign(e.deltaX) * 120;
      emitMouse("wheel", "left", pt.x, pt.y, dx, dy);
    },
    { passive: false }
  );

  // MOBILE TOUCH CONTROL (Trackpad Mode + Direct Touch Mode)
  let touchStartX = 0;
  let touchStartY = 0;
  let lastTouchX = 0;
  let lastTouchY = 0;
  let touchStartTime = 0;
  let touchMoved = false;

  screenStage.addEventListener(
    "touchstart",
    (e) => {
      if (!connected) return;
      lastRealTouchAt = performance.now();
      if (e.touches.length === 1) {
        const t = e.touches[0];
        touchStartX = lastTouchX = t.clientX;
        touchStartY = lastTouchY = t.clientY;
        touchStartTime = performance.now();
        touchMoved = false;

        if (touchMode === "direct") {
          const pt = getNormalizedCoords(t.clientX, t.clientY);
          cursorX = pt.x;
          cursorY = pt.y;
          emitMouse("down", "left", cursorX, cursorY);
        }
      }
    },
    { passive: false }
  );

  screenStage.addEventListener(
    "touchmove",
    (e) => {
      if (!connected) return;
      lastRealTouchAt = performance.now();
      if (zoomPercent > 100 && e.touches.length === 2) {
        // Allow two-finger scroll/pan when zoomed
        return;
      }
      e.preventDefault();

      if (e.touches.length === 1) {
        const t = e.touches[0];
        const dx = t.clientX - lastTouchX;
        const dy = t.clientY - lastTouchY;
        if (
          Math.abs(t.clientX - touchStartX) > 6 ||
          Math.abs(t.clientY - touchStartY) > 6
        ) {
          touchMoved = true;
        }
        lastTouchX = t.clientX;
        lastTouchY = t.clientY;

        if (touchMode === "trackpad") {
          const w = Math.max(280, screenStage.clientWidth);
          const h = Math.max(280, screenStage.clientHeight);
          const sensitivity = 1.35;
          cursorX = Math.min(1, Math.max(0, cursorX + (dx / w) * sensitivity));
          cursorY = Math.min(1, Math.max(0, cursorY + (dy / h) * sensitivity));
          updateVirtualCursorPosition();

          const now = performance.now();
          if (now - lastMoveSentAt >= 20) {
            lastMoveSentAt = now;
            emitMouse("move", "left", cursorX, cursorY);
          }
        } else {
          const pt = getNormalizedCoords(t.clientX, t.clientY);
          cursorX = pt.x;
          cursorY = pt.y;
          const now = performance.now();
          if (now - lastMoveSentAt >= 20) {
            lastMoveSentAt = now;
            emitMouse("move", "left", cursorX, cursorY);
          }
        }
      }
    },
    { passive: false }
  );

  screenStage.addEventListener(
    "touchend",
    (e) => {
      if (!connected) return;
      lastRealTouchAt = performance.now();
      const duration = performance.now() - touchStartTime;

      if (touchMode === "direct") {
        emitMouse("up", "left", cursorX, cursorY);
      } else {
        // In trackpad mode, quick tap without movement = Left Click!
        if (!touchMoved && duration < 260) {
          emitMouse("click", "left", cursorX, cursorY);
        }
      }
    },
    { passive: false }
  );

  // Mobile Dock Buttons
  mobLeftClick.addEventListener("click", () =>
    emitMouse("click", "left", cursorX, cursorY)
  );
  mobDblClick.addEventListener("click", () =>
    emitMouse("dblclick", "left", cursorX, cursorY)
  );
  mobRightClick.addEventListener("click", () =>
    emitMouse("click", "right", cursorX, cursorY)
  );
  mobDragToggle.addEventListener("click", () => {
    isDraggingHold = !isDraggingHold;
    mobDragToggle.classList.toggle("active-drag", isDraggingHold);
    emitMouse(isDraggingHold ? "down" : "up", "left", cursorX, cursorY);
  });
  mobScrollUp.addEventListener("click", () =>
    emitMouse("wheel", "left", cursorX, cursorY, 0, -240)
  );
  mobScrollDown.addEventListener("click", () =>
    emitMouse("wheel", "left", cursorX, cursorY, 0, 240)
  );

  // PHYSICAL KEYBOARD FORWARDING (PC Mode)
  function isTypingInUI(target) {
    if (!target || target === screenStage || target === remoteCanvas) return false;
    const tag = target.tagName;
    if (tag !== "INPUT" && tag !== "TEXTAREA") return false;
    // Ignore hidden login inputs once workspace is active!
    return target.offsetParent !== null;
  }

  window.addEventListener("keydown", (e) => {
    if (!connected || isTypingInUI(e.target)) return;

    // Allow native browser paste event on Ctrl+V so files, screenshots & text paste seamlessly!
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "v") {
      sendJSON({ type: "keyboard", action: "up", key: "Control", code: "ControlLeft" });
      return;
    }

    // On Ctrl+C, execute atomic combo on Remote PC (which also auto-syncs copied text back!)
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "c") {
      e.preventDefault();
      sendJSON({ type: "keyboard", action: "up", key: "Control", code: "ControlLeft" });
      sendJSON({ type: "keyboard", action: "combo", key: "ctrl+c" });
      return;
    }

    e.preventDefault();
    sendJSON({
      type: "keyboard",
      action: "down",
      key: e.key,
      code: e.code,
    });
  });

  window.addEventListener("keyup", (e) => {
    if (!connected || isTypingInUI(e.target)) return;
    e.preventDefault();
    sendJSON({
      type: "keyboard",
      action: "up",
      key: e.key,
      code: e.code,
    });
  });

  // MOBILE & TOOLBAR KEYBOARD DRAWER (1-Tap Live Mobile Typing + Full Paste Box)
  function resetLiveKbdSentinel() {
    if (!liveKbdInput) return;
    liveKbdInput.value = " ";
    try {
      liveKbdInput.setSelectionRange(1, 1);
    } catch (_) {}
  }

  function toggleMobileKeyboard() {
    keyboardDrawer.classList.toggle("hidden");
    const isOpen = !keyboardDrawer.classList.contains("hidden");
    btnKbdBar.classList.toggle("active-btn", isOpen);
    if (mobOpenKbd) {
      mobOpenKbd.classList.toggle("active-drag", isOpen);
    }
    if (isOpen) {
      if (liveKbdInput) {
        resetLiveKbdSentinel();
        liveKbdInput.focus();
      } else {
        mobileTextInput.focus();
      }
    }
  }

  btnKbdBar.addEventListener("click", toggleMobileKeyboard);
  if (mobOpenKbd) {
    mobOpenKbd.addEventListener("click", toggleMobileKeyboard);
  }

  if (liveKbdInput) {
    liveKbdInput.addEventListener("focus", resetLiveKbdSentinel);

    liveKbdInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        sendJSON({ type: "keyboard", action: "press", key: "Enter" });
        resetLiveKbdSentinel();
      } else if (e.key === "Backspace" && liveKbdInput.value === " ") {
        e.preventDefault();
        sendJSON({ type: "keyboard", action: "press", key: "Backspace" });
      }
    });

    liveKbdInput.addEventListener("input", () => {
      const val = liveKbdInput.value;
      if (val === "") {
        sendJSON({ type: "keyboard", action: "press", key: "Backspace" });
      } else if (val.startsWith(" ") && val.length > 1) {
        const added = val.slice(1);
        sendJSON({ type: "keyboard", action: "text", text: added });
      } else if (!val.startsWith(" ")) {
        if (val.length > 0) {
          sendJSON({ type: "keyboard", action: "text", text: val });
        }
      }
      resetLiveKbdSentinel();
    });
  }

  function flushMobileText() {
    const val = mobileTextInput.value;
    if (!val) return;
    sendJSON({
      type: "keyboard",
      action: "text",
      text: val,
    });
    mobileTextInput.value = "";
  }

  btnSendText.addEventListener("click", flushMobileText);
  mobileTextInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      if (mobileTextInput.value) {
        flushMobileText();
      }
      sendJSON({ type: "keyboard", action: "press", key: "Enter" });
    }
  });

  btnKeyBksp.addEventListener("click", () =>
    sendJSON({ type: "keyboard", action: "press", key: "Backspace" })
  );
  btnKeyEnter.addEventListener("click", () =>
    sendJSON({ type: "keyboard", action: "press", key: "Enter" })
  );

  document.querySelectorAll(".shortcut-strip .key-chip").forEach((chip) => {
    chip.addEventListener("click", () => {
      const combo = chip.getAttribute("data-combo");
      const key = chip.getAttribute("data-key");
      if (combo) {
        sendJSON({ type: "keyboard", action: "combo", key: combo });
      } else if (key) {
        sendJSON({ type: "keyboard", action: "press", key });
      }
    });
  });

  // SIDE PANELS MANAGEMENT
  function togglePanel(panel) {
    const wasHidden = panel.classList.contains("hidden");
    [chatPanel, filesPanel, clipboardPanel].forEach((p) =>
      p.classList.add("hidden")
    );
    if (wasHidden) {
      panel.classList.remove("hidden");
    }
  }

  document.querySelectorAll(".close-panel").forEach((btn) => {
    btn.addEventListener("click", () => {
      const id = btn.getAttribute("data-close");
      document.getElementById(id)?.classList.add("hidden");
    });
  });

  btnChat.addEventListener("click", () => {
    togglePanel(chatPanel);
    if (!chatPanel.classList.contains("hidden")) {
      unreadChats = 0;
      chatBadge.classList.add("hidden");
      chatInput.focus();
    }
  });

  btnFiles.addEventListener("click", () => togglePanel(filesPanel));
  btnClipboard.addEventListener("click", () => {
    togglePanel(clipboardPanel);
    if (!clipboardPanel.classList.contains("hidden")) {
      sendJSON({ type: "clipboard_get" });
    }
  });

  // LIVE CHAT
  function appendChat(sender, text, ts, isMine) {
    const div = document.createElement("div");
    div.className = "chat-bubble" + (isMine ? " mine" : "");
    const meta = document.createElement("div");
    meta.className = "chat-meta";
    meta.textContent = `${sender} • ${ts || ""}`;
    const body = document.createElement("div");
    body.textContent = text;
    div.appendChild(meta);
    div.appendChild(body);
    chatMessages.appendChild(div);
    chatMessages.scrollTop = chatMessages.scrollHeight;
  }

  chatForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const txt = chatInput.value.trim();
    if (!txt) return;
    const now = new Date();
    const ts = `${String(now.getHours()).padStart(2, "0")}:${String(
      now.getMinutes()
    ).padStart(2, "0")}`;
    sendJSON({
      type: "chat",
      sender: detectDeviceName(),
      message: txt,
      timestamp: ts,
    });
    appendChat("You", txt, ts, true);
    chatInput.value = "";
  });

  // CLIPBOARD SYNC
  btnPushClip.addEventListener("click", () => {
    sendJSON({
      type: "clipboard_set",
      clipboard: clipboardTextarea.value,
    });
  });

  btnPullClip.addEventListener("click", () => {
    sendJSON({ type: "clipboard_get" });
  });

  // FILE TRANSFER (Two-Way + Drag & Drop + Ctrl+V Paste!)
  const autoPasteFileIds = new Set();
  const incomingDownloads = new Map();

  function arrayBufferToBase64(bytes) {
    let binary = "";
    const len = bytes.byteLength;
    for (let i = 0; i < len; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    return btoa(binary);
  }

  function base64ToUint8Array(b64) {
    if (!b64) return new Uint8Array(0);
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }

  function showTransferNotice(text) {
    filesPanel.classList.remove("hidden");
    const item = document.createElement("div");
    item.className = "transfer-item";
    item.innerHTML = `<div class="ft-status">${text}</div>`;
    fileTransferList.prepend(item);
  }

  function updateFileStatus(fileId, statusText) {
    const el = document.getElementById(`ft-${fileId}`);
    if (el) {
      el.querySelector(".ft-status").textContent = statusText;
    }
  }

  function handleRemoteFileChunk(msg) {
    if (!msg.file_id || !msg.file_name) return;
    filesPanel.classList.remove("hidden");

    let dl = incomingDownloads.get(msg.file_id);
    if (!dl) {
      dl = { chunks: [], received: 0, total: msg.file_size || 0, name: msg.file_name };
      incomingDownloads.set(msg.file_id, dl);

      const item = document.createElement("div");
      item.className = "transfer-item";
      item.id = `ft-${msg.file_id}`;
      item.innerHTML = `<strong>⬇ ${msg.file_name}</strong><div class="ft-status">Downloading 0%...</div>`;
      fileTransferList.prepend(item);
    }

    if (msg.file_data) {
      const bytes = base64ToUint8Array(msg.file_data);
      dl.chunks.push(bytes);
      dl.received += bytes.byteLength;
    }

    if (dl.total > 0) {
      const pct = Math.min(100, Math.round((dl.received / dl.total) * 100));
      updateFileStatus(msg.file_id, `Downloading ${pct}%...`);
    }

    if (msg.eof) {
      incomingDownloads.delete(msg.file_id);
      const blob = new Blob(dl.chunks, { type: "application/octet-stream" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = dl.name;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 15000);
      updateFileStatus(msg.file_id, `Downloaded to your PC (${Math.round(dl.received / 1024) || 1} KB)!`);
    }
  }

  async function uploadFileList(files, { autoPasteOnRemote = false } = {}) {
    if (!files.length || !connected) return;
    filesPanel.classList.remove("hidden");

    const CHUNK_SIZE = 48 * 1024;
    for (const file of files) {
      const fileId = `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      if (autoPasteOnRemote) {
        autoPasteFileIds.add(fileId);
      }
      const item = document.createElement("div");
      item.className = "transfer-item";
      item.id = `ft-${fileId}`;
      item.innerHTML = `<strong>⬆ ${file.name}</strong><div class="ft-status">Uploading 0%...</div>`;
      fileTransferList.prepend(item);

      const buf = await file.arrayBuffer();
      const total = buf.byteLength;
      if (total === 0) {
        sendJSON({
          type: "file_chunk",
          file_id: fileId,
          file_name: file.name,
          file_size: 0,
          file_data: "",
          eof: true,
        });
        continue;
      }

      for (let offset = 0; offset < total; offset += CHUNK_SIZE) {
        const end = Math.min(total, offset + CHUNK_SIZE);
        const slice = new Uint8Array(buf, offset, end - offset);
        const isLast = end >= total;
        sendJSON({
          type: "file_chunk",
          file_id: fileId,
          file_name: file.name,
          file_size: total,
          file_data: arrayBufferToBase64(slice),
          eof: isLast,
        });
        const pct = Math.round((end / total) * 100);
        updateFileStatus(fileId, `Uploading ${pct}%...`);
        await new Promise((r) => setTimeout(r, 8));
      }
    }
  }

  btnUploadFiles.addEventListener("click", async () => {
    const files = Array.from(filePicker.files || []);
    await uploadFileList(files, { autoPasteOnRemote: false });
    filePicker.value = "";
  });

  if (btnDownloadRemoteFile) {
    btnDownloadRemoteFile.addEventListener("click", () => {
      if (!connected) return;
      sendJSON({ type: "request_remote_file" });
    });
  }

  // Drag & Drop files directly onto the Remote Desktop window
  window.addEventListener("dragover", (e) => {
    if (!connected) return;
    e.preventDefault();
  });

  window.addEventListener("drop", (e) => {
    if (!connected) return;
    e.preventDefault();
    const files = Array.from(e.dataTransfer?.files || []);
    if (files.length > 0) {
      uploadFileList(files, { autoPasteOnRemote: false });
    }
  });

  // Seamless Ctrl+V Paste for BOTH Files/Images AND Text!
  window.addEventListener("paste", (e) => {
    if (!connected || isTypingInUI(e.target)) return;
    e.preventDefault();

    const files = Array.from(e.clipboardData?.files || []);
    if (files.length > 0) {
      uploadFileList(files, { autoPasteOnRemote: true });
      return;
    }

    const txt = e.clipboardData?.getData("text/plain") || "";
    if (txt) {
      sendJSON({
        type: "clipboard_set_and_paste",
        clipboard: txt,
      });
    } else {
      // Fallback: trigger Ctrl+V on Remote PC (for files copied inside the Remote PC itself)
      sendJSON({ type: "keyboard", action: "combo", key: "ctrl+v" });
    }
  });

  // Auto-connect if launched from Desktop App (?id=...&pw=...)
  const params = new URLSearchParams(location.search);
  const qId = params.get("id");
  const qPw = params.get("pw");
  if (qId) {
    partnerIdInput.value = qId;
    partnerIdInput.dispatchEvent(new Event("input"));
  }
  if (qPw) {
    partnerPwInput.value = qPw;
  }
  if (qId && qPw) {
    startSession(qId, qPw);
  }
})();
