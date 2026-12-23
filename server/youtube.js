export function updateYouTubePlayback(room, socketId, command) {
    if (!room || room.hostId !== socketId) {
        return { ok: false, message: "Only the host can control YouTube playback." };
    }

    const action = command?.action;

    if (action === "stop") {
        room.youtube = null;
        return { ok: true };
    }

    if (action === "load") {
        if (room.screenSharerId) {
            return { ok: false, message: "Stop screen sharing before loading YouTube." };
        }

        if (typeof command.videoId !== "string" || !/^[\w-]{11}$/.test(command.videoId)) {
            return { ok: false, message: "Enter a valid YouTube video link." };
        }

        room.youtube = {
            videoId: command.videoId,
            position: 0,
            playing: false,
            updatedAt: Date.now()
        };
        return { ok: true };
    }

    if (
        !room.youtube ||
        room.youtube.videoId !== command?.videoId ||
        !["play", "pause", "seek"].includes(action) ||
        !Number.isFinite(command.position) ||
        command.position < 0 ||
        command.position > 86400
    ) {
        return { ok: false, message: "Could not update YouTube playback." };
    }

    room.youtube = {
        videoId: room.youtube.videoId,
        position: command.position,
        playing: action === "seek" ? room.youtube.playing : action === "play",
        updatedAt: Date.now()
    };
    return { ok: true };
}
