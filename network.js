// ===================================================
// PROJECT NOSTALGIA - UNIFIED NETWORK ADAPTER
// Supports:
// 1. Socket.IO (when hosted with Node backend)
// 2. PeerJS / WebRTC (100% serverless on GitHub Pages)
// ===================================================

const NOSTALGIA_ICE_SERVERS = [
    { urls: "stun:stun.l.google.com:19302" },
    { urls: "stun:stun1.l.google.com:19302" },
    { urls: "stun:stun2.l.google.com:19302" },
    { urls: "stun:global.stun.twilio.com:3478" },
    {
        urls: "turn:openrelay.metered.ca:80",
        username: "openrelayproject",
        credential: "openrelayproject"
    },
    {
        urls: "turn:openrelay.metered.ca:443",
        username: "openrelayproject",
        credential: "openrelayproject"
    },
    {
        urls: "turn:openrelay.metered.ca:443?transport=tcp",
        username: "openrelayproject",
        credential: "openrelayproject"
    }
];

class NetworkAdapter {
    constructor() {
        this.listeners = {};
        this.mode = "detecting"; // 'detecting' | 'socket' | 'webrtc'
        this.socket = null;
        this.peer = null;
        this.connections = []; // For Host in WebRTC mode
        this.guestConn = null; // Active joined guest connection on Host
        this.connToHost = null; // For Guest in WebRTC mode
        this.isHost = false;
        this.roomState = null;
        this.roomCode = null;
        this.timerInterval = null;
        this.pendingQueue = [];
        this._detectTimer = null;
        this._joinSessionId = 0;
        this._joinRetryTimer = null;
        this._joinAttemptTimer = null;
        this._guestJoined = false;
        this._onGuestJoinedSuccess = null;
        this._onGuestJoinError = null;

        this.init();
    }

    on(event, callback) {
        if (!this.listeners[event]) {
            this.listeners[event] = [];
        }
        this.listeners[event].push(callback);
    }

    emitEvent(event, data) {
        if (this.listeners[event]) {
            this.listeners[event].forEach(cb => cb(data));
        }
    }

    init() {
        const host = window.location.hostname;
        const isStaticHost = host.includes("github.io") ||
                             window.location.protocol === "file:" ||
                             host.includes("pages.dev") ||
                             host.includes("netlify.app") ||
                             host.includes("vercel.app") ||
                             host.includes("projectnostalgia.com");

        if (isStaticHost || typeof io === "undefined") {
            this.mode = "webrtc";
            console.log("[Network] Static hosting detected. Operating in WebRTC Serverless P2P mode.");
            return;
        }

        try {
            this.socket = io({
                reconnectionAttempts: 1,
                timeout: 1500
            });

            // Fallback guard in case Socket.IO stalls silently
            this._detectTimer = setTimeout(() => {
                if (this.mode === "detecting") {
                    console.warn("[Network] Socket.IO detection timed out. Switching to WebRTC P2P mode.");
                    this.switchToWebRTC();
                }
            }, 1600);

            this.socket.on("connect", () => {
                if (this._detectTimer) {
                    clearTimeout(this._detectTimer);
                    this._detectTimer = null;
                }
                if (this.mode === "detecting") {
                    this.mode = "socket";
                    console.log("[Network] Connected to Node Socket.IO backend:", this.socket.id);
                    this.flushPendingQueue();
                } else if (this.mode === "webrtc") {
                    // Already fell back to WebRTC; close unused socket
                    try { this.socket.disconnect(); } catch (e) {}
                }
            });

            this.socket.on("connect_error", () => {
                if (this.mode === "detecting") {
                    console.warn("[Network] Socket.IO connection unavailable. Switching to WebRTC P2P mode.");
                    this.switchToWebRTC();
                }
            });

            const socketEvents = [
                "roomCreated", "roomJoined", "roomUpdated", "gameStarted",
                "guessResult", "turnNotice", "playerJoinedAnnouncement",
                "playerLeftAnnouncement", "reactionReceived", "chatMessage",
                "joinError", "roomError", "roomDisbanded"
            ];

            socketEvents.forEach(evt => {
                this.socket.on(evt, (data) => this.emitEvent(evt, data));
            });

        } catch (e) {
            this.switchToWebRTC();
        }
    }

    switchToWebRTC() {
        if (this._detectTimer) {
            clearTimeout(this._detectTimer);
            this._detectTimer = null;
        }
        this.mode = "webrtc";
        if (this.socket) {
            try { this.socket.disconnect(); } catch (e) {}
        }
        this.flushPendingQueue();
    }

    flushPendingQueue() {
        const queued = this.pendingQueue.splice(0, this.pendingQueue.length);
        queued.forEach(({ event, payload }) => this.emit(event, payload));
    }

    emit(event, payload) {
        if (this.mode === "socket") {
            if (this.socket && this.socket.connected) {
                this.socket.emit(event, payload);
            } else {
                this.pendingQueue.push({ event, payload });
            }
        } else if (this.mode === "webrtc") {
            this.handleWebRTCAction(event, payload);
        } else {
            // Still detecting Socket.IO vs static host: queue briefly until resolved
            this.pendingQueue.push({ event, payload });
        }
    }

    leaveRoom() {
        this._joinSessionId++;
        if (this._joinRetryTimer) clearTimeout(this._joinRetryTimer);
        if (this._joinAttemptTimer) clearTimeout(this._joinAttemptTimer);
        if (this.connToHost) {
            try { this.connToHost.close(); } catch (e) {}
            this.connToHost = null;
        }
        if (this.connections && this.connections.length) {
            this.connections.forEach(c => {
                try { c.close(); } catch (e) {}
            });
            this.connections = [];
        }
        this.guestConn = null;
        if (this.peer) {
            try { this.peer.destroy(); } catch (e) {}
            this.peer = null;
        }
        if (this.socket && this.socket.connected) {
            try { this.socket.disconnect(); } catch (e) {}
        }
        this.roomState = null;
    }

    // ===============================================
    // WEBRTC SERVERLESS P2P IMPLEMENTATION
    // ===============================================

    getPeerPrefix(code) {
        return "nostalgia-rm-" + code.toLowerCase();
    }

    handleWebRTCAction(event, payload) {
        switch (event) {
            case "createRoom":
                this.webrtcCreateRoom(payload);
                break;
            case "joinRoom":
                this.webrtcJoinRoom(payload);
                break;
            case "updateSettings":
                this.webrtcUpdateSettings(payload);
                break;
            case "startGame":
                this.webrtcStartGame(payload);
                break;
            case "guessLetter":
                this.webrtcGuessLetter(payload);
                break;
            case "nextRound":
                this.webrtcNextRound(payload);
                break;
            case "sendReaction":
                this.webrtcSendReaction(payload);
                break;
            case "sendChatMessage":
                this.webrtcSendChatMessage(payload);
                break;
        }
    }

    generateCode() {
        const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
        let c = "";
        for (let i = 0; i < 5; i++) c += chars.charAt(Math.floor(Math.random() * chars.length));
        return c;
    }

    webrtcCreateRoom(payload) {
        this.isHost = true;
        const code = (payload.roomCode || this.generateCode()).trim().toUpperCase();
        this.roomCode = code;
        const peerId = this.getPeerPrefix(code);

        this.initHostPeer(peerId, payload, code);
    }

    initHostPeer(peerId, payload, code) {
        if (typeof Peer === "undefined") {
            this.emitEvent("roomError", "PeerJS library is still loading. Please refresh and try again.");
            return;
        }

        try {
            if (this.peer) {
                try { this.peer.destroy(); } catch (e) {}
            }

            this.peer = new Peer(peerId, {
                host: "0.peerjs.com",
                port: 443,
                path: "/",
                secure: true,
                debug: 1,
                config: {
                    iceServers: NOSTALGIA_ICE_SERVERS
                }
            });

            this.peer.on("open", (id) => {
                console.log("[WebRTC Host] Room opened with Peer ID:", id);

                this.roomState = {
                    roomCode: code,
                    category: payload.category || "random",
                    mode: payload.mode || "standard",
                    timerSeconds: parseInt(payload.timerSeconds, 10) || 0,
                    password: (payload.password || "").trim(),
                    gameState: "lobby",
                    roundNumber: 0,
                    hostId: "host",
                    players: [
                        {
                            id: "host",
                            name: (payload.playerName || "Player 1").substring(0, 20),
                            avatar: payload.avatar || "👾",
                            score: 0,
                            roundsWon: 0,
                            isHost: true
                        }
                    ],
                    game: null,
                    chatMessages: []
                };

                this.emitEvent("roomCreated", { roomCode: code, playerName: payload.playerName });
                this.emitEvent("roomUpdated", this.getSanitizedState());
            });

            this.peer.on("connection", (conn) => {
                this.setupHostConnection(conn);
            });

            this.peer.on("disconnected", () => {
                console.warn("[WebRTC Host] Signaling disconnected, attempting reconnect...");
                if (this.peer && !this.peer.destroyed) {
                    try { this.peer.reconnect(); } catch (e) {}
                }
            });

            this.peer.on("error", (err) => {
                console.error("[WebRTC Host Error]", err);
                if (err.type === "unavailable-id") {
                    // ID taken, generate new code and update URL
                    const newCode = this.generateCode();
                    this.roomCode = newCode;
                    if (window.history && window.history.replaceState) {
                        window.history.replaceState({}, "", `?code=${newCode}&host=true`);
                    }
                    this.webrtcCreateRoom({ ...payload, roomCode: newCode });
                } else if (!this.roomState && (err.type === "network" || err.type === "server-error" || err.type === "socket-error")) {
                    this.emitEvent("roomError", "Could not connect to multiplayer signaling server. Please check your internet connection.");
                }
            });

        } catch (e) {
            console.error("[WebRTC Init Error]", e);
        }
    }

    setupHostConnection(conn) {
        conn._isJoinedGuest = false;

        conn.on("open", () => {
            console.log("[WebRTC Host] Guest peer data channel open:", conn.peer);
            this.connections.push(conn);
        });

        conn.on("data", (data) => {
            this.handleHostReceivedData(data, conn);
        });

        conn.on("close", () => {
            console.log("[WebRTC Host] Connection closed:", conn.peer);
            this.connections = this.connections.filter(c => c !== conn);

            // Only remove guest player if THIS connection was the active joined guest
            if (conn._isJoinedGuest && conn === this.guestConn && this.roomState && this.roomState.players.length > 1) {
                this.guestConn = null;
                const leaving = this.roomState.players[1];
                this.roomState.players.splice(1, 1);

                if (this.roomState.gameState === "playing" && this.roomState.game && this.roomState.game.turnPlayerId === "guest") {
                    this.roomState.game.currentTurnIndex = 0;
                    this.roomState.game.turnPlayerId = this.roomState.players[0].id;
                    this.roomState.game.turnPlayerName = this.roomState.players[0].name;
                }

                this.broadcast("playerLeftAnnouncement", `${leaving.name} left the room.`);
                this.broadcastRoomState();
            }
        });

        conn.on("error", (err) => {
            console.warn("[WebRTC Host Conn Error]", err);
        });
    }

    handleHostReceivedData(msg, conn) {
        if (!msg || !msg.type || !this.roomState) return;

        switch (msg.type) {
            case "guestJoin": {
                // Check if guest is reconnecting on a fresh retry connection
                const existingGuest = this.roomState.players.find(p => p.id === "guest");
                const isSamePeerReconnect = existingGuest && (
                    existingGuest._peerId === conn.peer ||
                    !this.guestConn ||
                    !this.guestConn.open
                );

                if (this.roomState.players.length >= 2 && !isSamePeerReconnect) {
                    conn.send({ type: "joinError", error: "Room is already full (maximum 2 players)." });
                    return;
                }

                // Password check in WebRTC mode
                if (this.roomState.password && this.roomState.password !== (msg.password || "").trim()) {
                    conn.send({ type: "joinError", error: "🔒 Incorrect room password. Please check with the host." });
                    return;
                }

                conn._isJoinedGuest = true;
                this.guestConn = conn;

                if (existingGuest) {
                    existingGuest.name = (msg.playerName || existingGuest.name || "Player 2").substring(0, 20);
                    existingGuest.avatar = msg.avatar || existingGuest.avatar || "🎮";
                    existingGuest._peerId = conn.peer;
                    const state = this.getSanitizedState();
                    conn.send({ type: "roomJoined", roomCode: this.roomState.roomCode, state });
                    this.broadcastRoomState();
                    return;
                }

                const guestPlayer = {
                    id: "guest",
                    _peerId: conn.peer,
                    name: (msg.playerName || "Player 2").substring(0, 20),
                    avatar: msg.avatar || "🎮",
                    score: 0,
                    roundsWon: 0,
                    isHost: false
                };
                this.roomState.players.push(guestPlayer);

                const sysMsg = {
                    id: Date.now(),
                    sender: "SYSTEM",
                    avatar: "📢",
                    text: `${guestPlayer.name} joined the room!`,
                    time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
                };
                this.roomState.chatMessages.push(sysMsg);
                if (this.roomState.chatMessages.length > 30) this.roomState.chatMessages.shift();

                const state = this.getSanitizedState();
                conn.send({ type: "roomJoined", roomCode: this.roomState.roomCode, state });
                this.emitEvent("chatMessage", sysMsg);
                this.broadcast("playerJoinedAnnouncement", `${guestPlayer.name} joined!`);
                this.broadcastRoomState();
                break;
            }

            case "guessLetter":
                this.processGuess(msg.letter, "guest");
                break;

            case "startGame":
                // Host-only control: ignore guest attempts to start in standard lobby
                break;

            case "nextRound":
                // Only allowed from guest in custom mode when guest crafts next round
                if (this.roomState.mode === "custom") {
                    this.webrtcNextRound(msg);
                }
                break;

            case "sendReaction":
                this.broadcast("reactionReceived", msg);
                break;

            case "sendChatMessage": {
                const chatMsg = {
                    id: Date.now(),
                    sender: msg.sender,
                    avatar: msg.avatar,
                    text: (msg.text || "").substring(0, 100),
                    time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
                };
                this.roomState.chatMessages.push(chatMsg);
                if (this.roomState.chatMessages.length > 30) this.roomState.chatMessages.shift();
                this.broadcast("chatMessage", chatMsg);
                break;
            }
        }
    }

    webrtcJoinRoom(payload) {
        this.isHost = false;
        const code = (payload.roomCode || "").trim().toUpperCase();
        this.roomCode = code;
        const hostPeerId = this.getPeerPrefix(code);

        if (typeof Peer === "undefined") {
            this.emitEvent("joinError", "Multiplayer library is still loading. Please try again.");
            return;
        }

        // Invalidate any prior join attempt
        this._joinSessionId++;
        const sessionId = this._joinSessionId;
        if (this._joinRetryTimer) clearTimeout(this._joinRetryTimer);
        if (this._joinAttemptTimer) clearTimeout(this._joinAttemptTimer);

        this._guestJoined = false;
        let failed = false;
        let retryCount = 0;
        const maxRetries = 4;
        let activeConn = null;

        const isStale = () => sessionId !== this._joinSessionId || this._guestJoined || failed;

        const cleanupTimers = () => {
            if (this._joinRetryTimer) {
                clearTimeout(this._joinRetryTimer);
                this._joinRetryTimer = null;
            }
            if (this._joinAttemptTimer) {
                clearTimeout(this._joinAttemptTimer);
                this._joinAttemptTimer = null;
            }
        };

        this._onGuestJoinedSuccess = () => {
            this._guestJoined = true;
            cleanupTimers();
        };

        this._onGuestJoinError = () => {
            failed = true;
            cleanupTimers();
        };

        try {
            if (this.peer) {
                try { this.peer.destroy(); } catch (e) {}
            }

            this.emitEvent("connectionStatus", "Connecting to multiplayer network...");

            this.peer = new Peer({
                host: "0.peerjs.com",
                port: 443,
                path: "/",
                secure: true,
                debug: 1,
                config: {
                    iceServers: NOSTALGIA_ICE_SERVERS
                }
            });

            const scheduleRetry = (reason, delayMs = 1500) => {
                if (isStale()) return;
                cleanupTimers();
                if (activeConn) {
                    try { activeConn.close(); } catch (e) {}
                    activeConn = null;
                }

                if (retryCount < maxRetries) {
                    retryCount++;
                    this.emitEvent("connectionStatus", `${reason} Retrying (${retryCount}/${maxRetries})...`);
                    this._joinRetryTimer = setTimeout(() => {
                        if (!isStale()) connectToHost();
                    }, delayMs);
                } else {
                    failed = true;
                    this.emitEvent(
                        "joinError",
                        `Room "${code}" is not available right now. Check the code and ask the host to keep their room open.`
                    );
                }
            };

            const connectToHost = () => {
                if (isStale() || !this.peer || this.peer.destroyed) return;

                if (activeConn) {
                    try { activeConn.close(); } catch (e) {}
                    activeConn = null;
                }

                const attemptNum = retryCount + 1;
                console.log(`[WebRTC Guest] Attempting connection to Host Peer (${hostPeerId}). Attempt ${attemptNum}/${maxRetries + 1}`);
                this.emitEvent("connectionStatus", `Reaching room ${code} (attempt ${attemptNum}/${maxRetries + 1})...`);

                const conn = this.peer.connect(hostPeerId, { reliable: true });
                activeConn = conn;
                let connOpened = false;

                conn.on("open", () => {
                    if (isStale() || conn !== activeConn) {
                        try { conn.close(); } catch (e) {}
                        return;
                    }
                    connOpened = true;
                    cleanupTimers();
                    this.connToHost = conn;
                    console.log("[WebRTC Guest] Connected to host! Sending join request...");
                    this.emitEvent("connectionStatus", "Connected! Joining room...");
                    conn.send({
                        type: "guestJoin",
                        playerName: payload.playerName,
                        avatar: payload.avatar,
                        password: payload.password || ""
                    });
                });

                conn.on("data", (data) => {
                    if (conn !== activeConn) return;
                    this.handleGuestReceivedData(data);
                });

                conn.on("close", () => {
                    console.log("[WebRTC Guest] Connection to host closed");
                    if (conn !== activeConn) return;
                    if (this._guestJoined) {
                        this.emitEvent("roomDisbanded", "The host closed the room or disconnected.");
                    }
                });

                conn.on("error", (err) => {
                    console.error("[WebRTC Guest Conn Error]", err);
                    if (isStale() || conn !== activeConn || connOpened) return;
                    scheduleRetry("Connection hiccup.", 1200);
                });

                // Wait up to 6.5s for WebRTC ICE + DataChannel negotiation
                this._joinAttemptTimer = setTimeout(() => {
                    if (isStale() || conn !== activeConn || connOpened) return;
                    scheduleRetry("Host taking longer to respond.", 800);
                }, 6500);
            };

            this.peer.on("open", () => {
                if (!isStale()) connectToHost();
            });

            this.peer.on("disconnected", () => {
                if (!this._guestJoined && !failed && this.peer && !this.peer.destroyed) {
                    try { this.peer.reconnect(); } catch (e) {}
                }
            });

            this.peer.on("error", (err) => {
                console.error("[WebRTC Guest Peer Error]", err);
                if (isStale()) return;

                if (err.type === "peer-unavailable") {
                    scheduleRetry(`Room "${code}" not found yet.`, 1600);
                } else if (err.type === "network" || err.type === "server-error" || err.type === "socket-error" || err.type === "webrtc") {
                    scheduleRetry("Network glitch.", 1800);
                } else {
                    failed = true;
                    cleanupTimers();
                    this.emitEvent("joinError", `Could not locate room "${code}". Make sure the host has the room open.`);
                }
            });

        } catch (e) {
            console.error("[WebRTC Join Init Error]", e);
            this.emitEvent("joinError", `Failed to connect to room "${code}".`);
        }
    }

    handleGuestReceivedData(data) {
        if (!data || !data.type) return;

        switch (data.type) {
            case "roomJoined":
                if (this._onGuestJoinedSuccess) this._onGuestJoinedSuccess();
                this.emitEvent("roomJoined", data);
                if (data.state) this.emitEvent("roomUpdated", data.state);
                break;
            case "roomUpdated":
                this.emitEvent("roomUpdated", data.state);
                break;
            case "gameStarted":
                this.emitEvent("gameStarted", data.state);
                break;
            case "guessResult":
                this.emitEvent("guessResult", data);
                break;
            case "turnNotice":
                this.emitEvent("turnNotice", data.msg);
                break;
            case "playerJoinedAnnouncement":
                this.emitEvent("playerJoinedAnnouncement", data.msg);
                break;
            case "playerLeftAnnouncement":
                this.emitEvent("playerLeftAnnouncement", data.msg);
                break;
            case "reactionReceived":
                this.emitEvent("reactionReceived", data);
                break;
            case "chatMessage":
                this.emitEvent("chatMessage", data);
                break;
            case "joinError":
                if (this._onGuestJoinError) this._onGuestJoinError();
                this.emitEvent("joinError", data.error);
                break;
        }
    }

    broadcast(type, data) {
        const payload = typeof data === "object" ? { type, ...data } : { type, msg: data };
        this.emitEvent(type, payload);
        this.connections.forEach(conn => {
            if (conn.open) conn.send(payload);
        });
    }

    broadcastRoomState() {
        const state = this.getSanitizedState();
        this.emitEvent("roomUpdated", state);
        this.connections.forEach(conn => {
            if (conn.open) conn.send({ type: "roomUpdated", state });
        });
    }

    getSanitizedState() {
        if (!this.roomState) return null;
        let maskedGame = null;
        if (this.roomState.game) {
            const showFull = this.roomState.gameState === "roundOver";
            maskedGame = {
                categoryName: this.roomState.game.categoryName,
                categoryKey: this.roomState.game.categoryKey,
                hint: this.roomState.game.hint,
                displayLetters: showFull ? this.roomState.game.word.split("") : this.roomState.game.maskedWord,
                wordLength: this.roomState.game.word.length,
                revealedWord: showFull ? this.roomState.game.word : null,
                guessedLetters: this.roomState.game.guessedLetters,
                wrongGuesses: this.roomState.game.wrongGuesses,
                maxLives: this.roomState.game.maxLives,
                currentTurnId: this.roomState.game.turnPlayerId,
                currentTurnName: this.roomState.game.turnPlayerName,
                puzzleCreatorName: this.roomState.game.puzzleCreatorName,
                turnExpiresAt: this.roomState.game.turnExpiresAt,
                timerSeconds: this.roomState.timerSeconds,
                winnerName: this.roomState.game.winnerName,
                isVictory: this.roomState.game.isVictory
            };
        }

        return {
            roomCode: this.roomState.roomCode,
            category: this.roomState.category,
            mode: this.roomState.mode,
            timerSeconds: this.roomState.timerSeconds,
            hasPassword: Boolean(this.roomState.password),
            gameState: this.roomState.gameState,
            roundNumber: this.roomState.roundNumber || 0,
            hostId: "host",
            players: this.roomState.players.map(p => ({
                id: p.id,
                name: p.name,
                avatar: p.avatar,
                score: p.score,
                roundsWon: p.roundsWon,
                isHost: p.isHost
            })),
            game: maskedGame,
            chatMessages: this.roomState.chatMessages
        };
    }

    webrtcUpdateSettings(payload) {
        if (!this.isHost || !this.roomState) return;
        if (payload.category) this.roomState.category = payload.category;
        if (payload.mode) this.roomState.mode = payload.mode;
        if (payload.timerSeconds !== undefined) this.roomState.timerSeconds = parseInt(payload.timerSeconds, 10);
        if (payload.password !== undefined) this.roomState.password = (payload.password || "").trim();
        this.broadcastRoomState();
    }

    webrtcStartGame(payload) {
        if (!this.isHost || !this.roomState) return;
        this.initRound(payload ? payload.customPuzzle : null);
        const state = this.getSanitizedState();
        this.emitEvent("gameStarted", state);
        this.connections.forEach(conn => {
            if (conn.open) conn.send({ type: "gameStarted", state });
        });
    }

    initRound(customPuzzle) {
        let word, hint, catKey, catName, maskedWord, clueLetters;

        if (customPuzzle && customPuzzle.word) {
            word = customPuzzle.word.toUpperCase().trim();
            hint = customPuzzle.hint || "Custom secret puzzle!";
            catKey = "custom";
            catName = `✍️ ${customPuzzle.creatorName || "Player"}'s Custom Puzzle`;
            maskedWord = customPuzzle.maskedWord;
            clueLetters = customPuzzle.clueLetters || [];
        } else {
            const selected = window.NostalgiaWords.getRandomWord(this.roomState.category);
            word = selected.word;
            hint = selected.hint;
            catKey = selected.categoryKey;
            catName = selected.categoryName;
            clueLetters = window.NostalgiaWords.getStartingClues(word, "normal");
            maskedWord = word.split("").map(char => {
                if (char === " ") return " ";
                if (clueLetters.includes(char)) return char;
                return null;
            });
        }

        const roundNum = (this.roomState.roundNumber || 0);
        let turnIndex = 0;
        if (customPuzzle && this.roomState.players.length > 1) {
            const creatorIndex = this.roomState.players.findIndex(p => p.name === customPuzzle.creatorName);
            turnIndex = creatorIndex === 0 ? 1 : 0;
        } else if (this.roomState.players.length > 1) {
            turnIndex = roundNum % this.roomState.players.length;
        }

        const turnPlayer = this.roomState.players[turnIndex] || this.roomState.players[0];

        this.roomState.game = {
            word,
            hint,
            categoryKey: catKey,
            categoryName: catName,
            maskedWord,
            guessedLetters: clueLetters.map(l => ({ letter: l, correct: true })),
            wrongGuesses: 0,
            maxLives: 6,
            currentTurnIndex: turnIndex,
            turnPlayerId: turnPlayer.id,
            turnPlayerName: turnPlayer.name,
            puzzleCreatorName: customPuzzle ? customPuzzle.creatorName : null,
            turnExpiresAt: null,
            winnerName: null,
            isVictory: false
        };

        this.roomState.gameState = "playing";
        this.roomState.roundNumber = roundNum + 1;
    }

    webrtcGuessLetter(payload) {
        if (this.isHost) {
            this.processGuess(payload.letter, "host");
        } else if (this.connToHost && this.connToHost.open) {
            this.connToHost.send({ type: "guessLetter", letter: payload.letter });
        }
    }

    processGuess(char, playerId) {
        if (!this.roomState || this.roomState.gameState !== "playing" || !this.roomState.game) return;
        const letter = (char || "").toUpperCase();
        const game = this.roomState.game;

        if (this.roomState.players.length > 1 && game.turnPlayerId !== playerId) {
            if (playerId === "host") this.emitEvent("turnNotice", "Not your turn!");
            else if (this.guestConn && this.guestConn.open) {
                this.guestConn.send({ type: "turnNotice", msg: "It's not your turn yet!" });
            }
            return;
        }

        if (game.guessedLetters.some(g => g.letter === letter)) return;

        const isMatch = game.word.includes(letter);
        const player = this.roomState.players.find(p => p.id === playerId);

        if (isMatch) {
            let count = 0;
            for (let i = 0; i < game.word.length; i++) {
                if (game.word[i] === letter) {
                    game.maskedWord[i] = letter;
                    count++;
                }
            }
            if (player) player.score += count * 10;
            game.guessedLetters.push({ letter, correct: true });

            const solved = game.maskedWord.every(c => c !== null);
            if (solved) {
                this.roomState.gameState = "roundOver";
                game.isVictory = true;
                game.winnerName = player ? player.name : "Players";
                if (player) {
                    player.score += 50;
                    player.roundsWon += 1;
                }
                this.broadcast("guessResult", {
                    letter,
                    correct: true,
                    byPlayer: player ? player.name : "Player",
                    isRoundOver: true,
                    isVictory: true
                });
                this.broadcastRoomState();
                return;
            } else {
                this.broadcast("guessResult", {
                    letter,
                    correct: true,
                    byPlayer: player ? player.name : "Player",
                    isRoundOver: false
                });
            }
        } else {
            game.wrongGuesses += 1;
            game.guessedLetters.push({ letter, correct: false });

            if (game.wrongGuesses >= game.maxLives) {
                this.roomState.gameState = "roundOver";
                game.isVictory = false;
                game.winnerName = null;

                this.broadcast("guessResult", {
                    letter,
                    correct: false,
                    byPlayer: player ? player.name : "Player",
                    isRoundOver: true,
                    isVictory: false
                });
                this.broadcastRoomState();
                return;
            }

            if (this.roomState.players.length > 1) {
                game.currentTurnIndex = (game.currentTurnIndex + 1) % this.roomState.players.length;
                const nextPlayer = this.roomState.players[game.currentTurnIndex];
                game.turnPlayerId = nextPlayer.id;
                game.turnPlayerName = nextPlayer.name;
            }

            this.broadcast("guessResult", {
                letter,
                correct: false,
                byPlayer: player ? player.name : "Player",
                isRoundOver: false
            });
        }

        this.broadcastRoomState();
    }

    webrtcNextRound(payload) {
        if (this.isHost) {
            if (!this.roomState) return;
            this.initRound(payload ? payload.customPuzzle : null);
            const state = this.getSanitizedState();
            this.emitEvent("gameStarted", state);
            this.connections.forEach(conn => {
                if (conn.open) conn.send({ type: "gameStarted", state });
            });
        } else if (this.connToHost && this.connToHost.open) {
            this.connToHost.send({ type: "nextRound", ...payload });
        }
    }

    webrtcSendReaction(payload) {
        if (this.isHost) {
            this.broadcast("reactionReceived", payload);
        } else if (this.connToHost && this.connToHost.open) {
            this.connToHost.send({ type: "sendReaction", ...payload });
        }
    }

    webrtcSendChatMessage(payload) {
        if (this.isHost) {
            const chatMsg = {
                id: Date.now(),
                sender: payload.playerName || "Host",
                avatar: payload.avatar || "👾",
                text: (payload.text || "").substring(0, 100),
                time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
            };
            this.roomState.chatMessages.push(chatMsg);
            if (this.roomState.chatMessages.length > 30) this.roomState.chatMessages.shift();
            this.broadcast("chatMessage", chatMsg);
        } else if (this.connToHost && this.connToHost.open) {
            this.connToHost.send({
                type: "sendChatMessage",
                sender: payload.playerName || "Guest",
                avatar: payload.avatar || "🎮",
                text: payload.text
            });
        }
    }
}

// Global Singleton
window.GameNetwork = new NetworkAdapter();
