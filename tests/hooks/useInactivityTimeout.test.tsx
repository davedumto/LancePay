import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useInactivityTimeout } from "@/hooks/useInactivityTimeout";

const mockLogout = vi.fn();
let mockAuthenticated = true;

vi.mock("@privy-io/react-auth", () => ({
  usePrivy: () => ({
    logout: mockLogout,
    authenticated: mockAuthenticated,
  }),
}));

const mockToastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    error: (...args: unknown[]) => mockToastError(...args),
  },
}));

const TWENTY_MINUTES_MS = 20 * 60 * 1000;

describe("useInactivityTimeout", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockLogout.mockClear();
    mockToastError.mockClear();
    mockAuthenticated = true;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("logs out and shows toast after 20 minutes of inactivity when authenticated", () => {
    renderHook(() => useInactivityTimeout());

    act(() => {
      vi.advanceTimersByTime(TWENTY_MINUTES_MS - 1);
    });
    expect(mockLogout).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(mockLogout).toHaveBeenCalledTimes(1);
    expect(mockToastError).toHaveBeenCalledWith(
      "Session expired due to inactivity",
    );
  });

  it("resets the inactivity timer when user activity events fire", () => {
    renderHook(() => useInactivityTimeout());

    act(() => {
      vi.advanceTimersByTime(15 * 60 * 1000);
    });

    act(() => {
      window.dispatchEvent(new Event("mousedown"));
    });

    act(() => {
      vi.advanceTimersByTime(15 * 60 * 1000);
    });
    expect(mockLogout).not.toHaveBeenCalled();

    act(() => {
      vi.advanceTimersByTime(5 * 60 * 1000);
    });
    expect(mockLogout).toHaveBeenCalledTimes(1);
  });

  it("does not log out when user is not authenticated", () => {
    mockAuthenticated = false;
    renderHook(() => useInactivityTimeout());

    act(() => {
      vi.advanceTimersByTime(TWENTY_MINUTES_MS * 2);
    });

    expect(mockLogout).not.toHaveBeenCalled();
    expect(mockToastError).not.toHaveBeenCalled();
  });
});
