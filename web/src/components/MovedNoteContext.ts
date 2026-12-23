import { createContext } from "react";

/** Set inside an unfolded `MovedMessage` note, which already names the thread its message is in. */
export const MovedNoteContext = createContext(false);
