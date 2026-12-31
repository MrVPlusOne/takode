// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StoredUploadList } from "../../shared/uploads.js";
import { SettingsUploadsSection } from "./SettingsUploadsSection.js";

// The only place that deletes the user's uploaded originals: it must take a second press.

afterEach(() => vi.unstubAllGlobals());

it("lists uploads with what they take up, and deletes one only after a second press", async () => {
  const list: StoredUploadList = {
    machine: "devbox",
    freeBytes: 200 * 2 ** 30,
    uploads: [
      {
        id: "film-0001",
        name: "IMG_0042.MOV",
        size: 3 * 2 ** 30,
        received: 3 * 2 ** 30,
        finished: true,
        createdAt: 1,
        path: "/u/IMG_0042.MOV",
      },
      { id: "film-0002", name: "IMG_0043.MOV", size: 2 ** 30, received: 2 ** 29, finished: false, createdAt: 1 },
    ],
  };
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === "DELETE") list.uploads.shift();
    return Response.json(list);
  });
  vi.stubGlobal("fetch", fetchMock);
  render(<SettingsUploadsSection />);

  await waitFor(() =>
    expect(screen.getByTestId("settings-uploads-total").textContent).toBe(
      "2 files, 3.5 GB on devbox, which has 200.0 GB free.",
    ),
  );
  expect(screen.getByText(/Unfinished: 512 MB of 1.0 GB/)).toBeTruthy();

  fireEvent.click(screen.getAllByTestId("settings-upload-delete")[0]!);
  expect(fetchMock).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByTestId("settings-upload-delete-confirm"));
  await waitFor(() => expect(screen.queryByText("IMG_0042.MOV")).toBeNull());
  expect(fetchMock).toHaveBeenCalledWith("/api/uploads/film-0001", { method: "DELETE" });
});
