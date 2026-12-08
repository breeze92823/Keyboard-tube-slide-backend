import { listen } from "@colyseus/tools";

import app from "./app.config.js";
import { connectDb } from "./db.js";
import { installEvents } from "./events.js";
import { installRoomReporter } from "./legion-room-reporter.js";
import { installReporting } from "./reporting.js";

// Player-progress persistence (src/db.ts) connects before the room accepts
// players; connectDb() itself never throws or hangs (degrades to "no persistence").
await connectDb();

// Listens on PORT (or 2567).
await listen(app);

// Boxity: Open Rooms, ribbons + leaderboards + stats, events. All no-ops outside Boxity hosting.
installRoomReporter();
installReporting();
installEvents();
