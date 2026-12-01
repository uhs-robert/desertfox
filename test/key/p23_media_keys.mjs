// The a group and A: the media keys reach a video in another frame, inside a closed shadow root, with the key pressed in the top frame. The page /media_frames also holds a sandboxed frame and an about:blank frame, where the background's script injection may be refused.
// Each case reads what the page's video reports, so a second listener from a second injection shows as a double step.

export const areas = ["media", "keys"];

export async function run_cases({ run_case, setup, open_page, press_keys, wait_event, expect_absent, events, expect, in_active_tab, poll_until, settle_focus }) {
  const top = "p23_media";
  const inner = "p23_media_inner";
  const report = (page_id, type, check = () => true) => (event) => event.page_id === page_id && event.type === `media_${type}` && check(event);
  // The toast text sits in a closed shadow root. The extension's own world reads it with openOrClosedShadowRoot.
  const read_toast = () =>
    in_active_tab(`(() => {
      const host = [...document.documentElement.children].find((child) => child.style.zIndex === "2147483645");
      return host ? host.openOrClosedShadowRoot.querySelector(".desertfox-toast")?.textContent ?? "" : "";
    })()`);
  const wait_toast = (text) => poll_until(`the notice "${text}"`, async () => (await read_toast()) === text);

  await setup("open the media page and wait for the framed video to play", async () => {
    const mark = events.length;
    await open_page("media_frames", top, { new_tab: true });
    await wait_event(mark, report(inner, "play"), "the framed video to start");
  });

  await run_case("a> speeds up the video that plays in the other frame, not the larger idle one on top", async () => {
    const mark = events.length;
    await press_keys("a", ">");
    await wait_event(mark, report(inner, "ratechange", (event) => event.rate === 1.05), "the framed video at 1.05x");
    await wait_toast("Speed 1.05x");
    await expect_absent(mark, top, report(top, "ratechange"), "the idle top video changed speed");
  });

  await run_case("aP opens picture-in-picture on the playing video, and a second aP closes it", async () => {
    let mark = events.length;
    // The framed video plays at the start, and ap acts on the playing one. The first ap pauses it, and the second plays the largest video, the top one, which picture-in-picture needs.
    await press_keys("a", "p");
    await wait_event(mark, report(inner, "pause"), "the framed video to pause");
    mark = events.length;
    await press_keys("a", "p");
    await wait_event(mark, report(top, "play"), "the top video to play");
    mark = events.length;
    await press_keys("a", "P");
    await wait_event(mark, report(top, "enterpictureinpicture"), "picture-in-picture to open");
    await wait_toast("Picture-in-picture on");
    // In the nested session the picture-in-picture window takes the focus, so the next key needs the page focused again.
    await settle_focus();
    mark = events.length;
    await press_keys("a", "P");
    await wait_event(mark, report(top, "leavepictureinpicture"), "picture-in-picture to close");
  });

  // Firefox lets a frame play sound once the top page has had a key press, so the key's activation reaches play() through the background.
  await run_case("ap in the top frame plays a framed video with sound from another origin", async () => {
    const audible_inner = "p23_audible_inner";
    await open_page("media_frames", "p23_audible", { new_tab: true });
    const mark = events.length;
    await press_keys("a", "p");
    await wait_event(mark, report(audible_inner, "play", (event) => event.muted === false), "the framed video to play with sound");
  });

  // The key's transient activation stays in the top frame, so a frame from another origin refuses picture-in-picture.
  await run_case("aP on a video in a frame from another origin refuses in words", async () => {
    await open_page("media_frames", "p23_clip", { new_tab: true });
    const mark = events.length;
    await press_keys("a", "P");
    await wait_toast("This frame allows picture-in-picture only from a click in it");
    await expect_absent(mark, "p23_clip", report("p23_clip_inner", "enterpictureinpicture"), "picture-in-picture opened");
  });

  // The page's own fullscreenchange report is the proof that a key press through the background round trip still counts as the user gesture.
  await run_case("aF fullscreens the player box with its overlay, and F in the media mode it starts leaves", async () => {
    await open_page("media", "p23_full", { new_tab: true });
    const on_page = (type) => (event) => event.page_id === "p23_full" && event.type === type;
    let mark = events.length;
    await press_keys("a", "F");
    const entered = await wait_event(mark, on_page("media_fullscreen"), "fullscreen to start");
    expect(entered.element === "player", `the fullscreen element is "${entered.element}"`);
    mark = events.length;
    // The fullscreen started the media mode, where F toggles it and a is a plain key.
    await press_keys("F");
    const left = await wait_event(mark, on_page("media_fullscreen"), "fullscreen to end");
    expect(left.element === "", `the fullscreen element is "${left.element}"`);
  });

  await run_case("aF on a video in a frame fullscreens it, and F leaves although the top page is fullscreen too", async () => {
    await open_page("media_host", "p23_host", { new_tab: true });
    const on_frame = (event) => event.page_id === "p23_host_inner" && event.type === "media_fullscreen";
    let mark = events.length;
    await press_keys("a", "F");
    const entered = await wait_event(mark, on_frame, "fullscreen to start in the frame");
    expect(entered.element === "player", `the fullscreen element is "${entered.element}"`);
    mark = events.length;
    await press_keys("F");
    const left = await wait_event(mark, on_frame, "fullscreen to end in the frame");
    expect(left.element === "", `the fullscreen element is "${left.element}"`);
  });
}
