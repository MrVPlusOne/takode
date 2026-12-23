/** What the landing page's own script uses: its scenery and the app's seal (`site/site.js`). */
import { inkSealSvg } from "../scenic/ink-celebration.js";
import { setLookingAtScene, noteSceneOnScreen } from "../scenic/scene-look.js";
import { mountStage } from "./stage.js";

noteSceneOnScreen();
Object.assign(window, {
  TakodeScenes: {
    mount: mountStage,
    setLooking: setLookingAtScene,
    sealSvg: inkSealSvg,
  },
});
