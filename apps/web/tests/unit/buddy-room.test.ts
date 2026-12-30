/** The room for the chat on phones, with and without the keyboard. */
import { describe, expect, it } from "vitest";
import { roomFor } from "../../src/components/buddy/use-fill-height";

const phone = (patch = {}) => ({ innerHeight: 844, viewport: { height: 844, offsetTop: 0, scale: 1 }, top: 64, nav: 58, typing: false, ...patch });

describe("roomFor", () => {
  it("fills the space between the top bar and the bottom bar", () => {
    expect(roomFor(phone())).toEqual({ height: 722, top: null });
  });
  it("on a tall phone, ends above the keyboard", () => {
    expect(roomFor(phone({ viewport: { height: 508, offsetTop: 0, scale: 1 }, typing: true }))).toEqual({ height: 444, top: null });
  });
  it("on a short phone, takes all that the keyboard leaves, and never reaches under it", () => {
    const short = roomFor({ innerHeight: 568, viewport: { height: 315, offsetTop: 0, scale: 1 }, top: 64, nav: 58, typing: true });
    expect(short).toEqual({ height: 315, top: 0 });
  });
  it("follows the visible part when the browser has moved it", () => {
    expect(roomFor({ innerHeight: 568, viewport: { height: 315, offsetTop: 90, scale: 1 }, top: 64, nav: 0, typing: true })).toEqual({ height: 315, top: 90 });
  });
  it("where the window itself gets lower, does the same while something is typed", () => {
    expect(roomFor({ innerHeight: 300, viewport: { height: 300, offsetTop: 0, scale: 1 }, top: 64, nav: 58, typing: true })).toEqual({ height: 300, top: 0 });
    expect(roomFor({ innerHeight: 300, viewport: { height: 300, offsetTop: 0, scale: 1 }, top: 64, nav: 58, typing: false })).toEqual({ height: 320, top: null });
  });
  it("zooming in is not a keyboard", () => {
    expect(roomFor(phone({ viewport: { height: 422, offsetTop: 100, scale: 2 } }))).toEqual({ height: 722, top: null });
  });
});
