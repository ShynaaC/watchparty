import socket from "../net/socketClient.js";

const PLAYING = 1;
const PAUSED = 2;
const BUFFERING = 3;
const ENDED = 0;

let apiRequest;

export function initYouTube({ onError }) {
    const panel = document.getElementById("youtube-panel");
    const open = document.getElementById("open-youtube");
    const close = document.getElementById("close-youtube");
    const form = document.getElementById("youtube-form");
    const link = document.getElementById("youtube-link");
    const slot = document.getElementById("youtube-player-slot");
    const controls = document.getElementById("youtube-controls");
    const toggle = document.getElementById("youtube-toggle");
    const seek = document.getElementById("youtube-seek");
    const join = document.getElementById("youtube-join");
    const mute = document.getElementById("youtube-mute");
    const stop = document.getElementById("youtube-stop");
    const status = document.getElementById("youtube-status");
    const listeners = new AbortController();
    const { signal } = listeners;

    let playback = null;
    let host = false;
    let shareBusy = false;
    let formOpen = false;
    let commandPending = false;
    let player = null;
    let playerVersion = 0;
    let ready = false;
    let blocked = false;
    let scrubbing = false;
    let positionAtReceipt = 0;
    let receivedAt = 0;

    function showStatus(message = "") {
        status.textContent = message;
        status.hidden = !message;
    }

    function updateControls() {
        open.hidden = !host || shareBusy || Boolean(playback) || formOpen;
        panel.hidden = !playback && !formOpen;
        form.hidden = !formOpen;
        slot.hidden = !playback;
        controls.hidden = !playback;
        toggle.hidden = !host;
        seek.hidden = !host;
        stop.hidden = !host;
        toggle.textContent = playback?.playing ? "Pause" : "Play";
        toggle.disabled = !ready || commandPending;
        stop.disabled = commandPending;
        form.querySelector('button[type="submit"]').disabled = commandPending;
        join.hidden = !ready || !blocked || !playback?.playing;
        mute.disabled = !ready;
        const muted = ready && player.isMuted();
        mute.textContent = muted ? "Unmute" : "Mute";
        mute.setAttribute("aria-pressed", String(muted));
    }

    function receiveRoom(room, localShareBusy) {
        host = room?.hostId === socket.id && Boolean(socket.id);
        shareBusy = localShareBusy || Boolean(room?.screenSharerId);
        const next = room?.youtube ?? null;
        const changedVideo = next?.videoId !== playback?.videoId;
        const changedState = changedVideo ||
            next?.updatedAt !== playback?.updatedAt ||
            next?.position !== playback?.position ||
            next?.playing !== playback?.playing;
        playback = next;

        if (!host || shareBusy || playback) {
            formOpen = false;
        }

        if (playback && (changedState || Number.isFinite(room.serverTime))) {
            const serverTime = room.serverTime ?? playback.updatedAt;
            positionAtReceipt = playback.position + (playback.playing
                ? Math.max(0, serverTime - playback.updatedAt) / 1000
                : 0);
            receivedAt = performance.now();
        }

        updateControls();

        if (changedVideo) {
            resetPlayer();
            if (playback) {
                void loadPlayer(playback.videoId, playerVersion);
            }
        } else if (changedState) {
            syncPlayer(true);
            updateControls();
        }
    }

    async function sendCommand(action, options = {}) {
        if (!host || commandPending || !socket.connected) {
            return;
        }

        commandPending = true;
        updateControls();

        try {
            const result = await socket.timeout(5000).emitWithAck("youtube:command", {
                action,
                videoId: playback?.videoId,
                ...options
            });

            if (!result?.ok) {
                onError(result?.message || "Could not update YouTube playback.");
            }
        } catch {
            onError("The server did not answer the YouTube request.");
        } finally {
            commandPending = false;
            if (!signal.aborted) {
                updateControls();
            }
        }
    }

    function resetPlayer() {
        playerVersion += 1;
        ready = false;
        blocked = false;
        scrubbing = false;
        player?.destroy();
        player = null;
        slot.replaceChildren();
        showStatus();
        updateControls();
    }

    async function loadPlayer(videoId, version) {
        showStatus("Loading YouTube video...");
        try {
            const YT = await loadYouTubeApi();
            if (version !== playerVersion) {
                return;
            }

            const frame = document.createElement("iframe");
            const url = new URL(`https://www.youtube.com/embed/${videoId}`);
            url.search = new URLSearchParams({
                enablejsapi: "1",
                origin: window.location.origin,
                controls: "0",
                disablekb: "1",
                playsinline: "1"
            });
            frame.title = "YouTube video";
            frame.allow = "autoplay; encrypted-media; picture-in-picture";
            frame.allowFullscreen = true;
            frame.referrerPolicy = "strict-origin-when-cross-origin";
            frame.src = url;
            slot.append(frame);

            player = new YT.Player(frame, {
                events: {
                    onReady: () => {
                        if (version !== playerVersion) return;
                        ready = true;
                        showStatus();
                        syncPlayer(true);
                        updateControls();
                    },
                    onStateChange: ({ data }) => {
                        if (version !== playerVersion || !ready) return;
                        if (data === PLAYING && blocked) {
                            blocked = false;
                            showStatus();
                            updateControls();
                        }
                        if (data === ENDED && host && playback.playing) {
                            void sendCommand("pause", { position: player.getCurrentTime() });
                        }
                    },
                    onAutoplayBlocked: () => {
                        if (version !== playerVersion || !playback.playing) return;
                        blocked = true;
                        showStatus("Select Resume Playback to join the room video.");
                        updateControls();
                    },
                    onError: () => {
                        if (version !== playerVersion) return;
                        ready = false;
                        showStatus("YouTube could not play this video here. Try a different video link.");
                        updateControls();
                    }
                }
            });
        } catch {
            if (version === playerVersion) {
                showStatus("Could not load YouTube. Check your connection and try again.");
            }
        }
    }

    function syncPlayer(force = false) {
        if (!ready || !playback) return;

        const duration = player.getDuration();
        const current = player.getCurrentTime();
        const state = player.getPlayerState();
        const elapsed = playback.playing ? (performance.now() - receivedAt) / 1000 : 0;
        const position = duration > 0
            ? Math.min(duration, positionAtReceipt + elapsed)
            : positionAtReceipt + elapsed;
        const reachedEnd = duration > 0 && position >= duration;

        if (!scrubbing) {
            seek.max = String(Math.floor(duration || 0));
            seek.value = String(Math.floor(playback.playing ? current || 0 : position));
        }
        seek.disabled = !duration || commandPending;

        if (!playback.playing || reachedEnd) {
            if (state === PLAYING || state === BUFFERING) player.pauseVideo();
            if (Math.abs(current - position) > 0.5 && state === PAUSED) {
                player.seekTo(position, true);
            } else if (force && Math.abs(current - position) > 0.5 && state !== PAUSED) {
                player.cueVideoById({ videoId: playback.videoId, startSeconds: position });
            }
            if (blocked) {
                blocked = false;
                showStatus();
                updateControls();
            }
            return;
        }

        if (blocked || (state === BUFFERING && !force)) return;

        if (Math.abs(current - position) > (force ? 0.5 : 2)) {
            player.seekTo(position, true);
        }
        if (state !== PLAYING) player.playVideo();
    }

    open.addEventListener("click", () => {
        formOpen = true;
        updateControls();
        link.focus();
    }, { signal });
    close.addEventListener("click", () => {
        formOpen = false;
        showStatus();
        updateControls();
        open.focus();
    }, { signal });
    form.addEventListener("submit", (event) => {
        event.preventDefault();
        const videoId = parseYouTubeLink(link.value);
        if (videoId) {
            showStatus();
            void sendCommand("load", { videoId });
        } else {
            showStatus("Enter a valid YouTube video link.");
        }
    }, { signal });
    toggle.addEventListener("click", () => {
        if (!ready || !playback) return;
        const current = player.getCurrentTime();
        const duration = player.getDuration();
        const atEnd = player.getPlayerState() === ENDED || (duration > 0 && current >= duration);
        const position = playback.playing ? current : atEnd ? 0 : playback.position;
        if (!playback.playing) {
            // Start within the click so browsers that require a gesture can play.
            if (Math.abs(current - position) > 0.5 || atEnd) player.seekTo(position, true);
            player.playVideo();
        }
        void sendCommand(playback.playing ? "pause" : "play", { position });
    }, { signal });
    seek.addEventListener("input", () => { scrubbing = true; }, { signal });
    seek.addEventListener("blur", () => { scrubbing = false; }, { signal });
    seek.addEventListener("change", () => {
        scrubbing = false;
        void sendCommand("seek", { position: Number(seek.value) });
    }, { signal });
    join.addEventListener("click", () => {
        blocked = false;
        showStatus();
        syncPlayer(true);
        updateControls();
    }, { signal });
    mute.addEventListener("click", () => {
        if (!ready) return;
        if (player.isMuted()) player.unMute();
        else player.mute();
        updateControls();
    }, { signal });
    stop.addEventListener("click", () => void sendCommand("stop"), { signal });
    document.addEventListener("visibilitychange", () => {
        if (!document.hidden) syncPlayer();
    }, { signal });
    const syncTimer = window.setInterval(() => syncPlayer(), 1500);

    return {
        receiveRoom,
        cleanup() {
            listeners.abort();
            window.clearInterval(syncTimer);
            receiveRoom(null, false);
        }
    };
}

function parseYouTubeLink(value) {
    try {
        const url = new URL(value.trim());
        if (!["https:", "http:"].includes(url.protocol)) return null;

        let id;
        if (url.hostname === "youtu.be") {
            id = url.pathname.split("/")[1];
        } else if (["youtube.com", "www.youtube.com", "m.youtube.com"].includes(url.hostname)) {
            const [, type, pathId] = url.pathname.split("/");
            id = type === "watch" ? url.searchParams.get("v") :
                ["shorts", "embed", "live"].includes(type) ? pathId : null;
        }
        return typeof id === "string" && /^[\w-]{11}$/.test(id) ? id : null;
    } catch {
        return null;
    }
}

function loadYouTubeApi() {
    if (window.YT?.Player) return Promise.resolve(window.YT);

    apiRequest ??= new Promise((resolve, reject) => {
        const script = document.createElement("script");
        const timeout = window.setTimeout(fail, 12000);

        function fail() {
            window.clearTimeout(timeout);
            script.remove();
            window.onYouTubeIframeAPIReady = undefined;
            reject(new Error("YouTube player API unavailable"));
        }

        window.onYouTubeIframeAPIReady = () => {
            window.clearTimeout(timeout);
            resolve(window.YT);
        };
        script.addEventListener("error", fail, { once: true });
        script.src = "https://www.youtube.com/iframe_api";
        document.head.append(script);
    }).catch((error) => {
        apiRequest = null;
        throw error;
    });

    return apiRequest;
}
