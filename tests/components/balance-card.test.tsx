import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent } from "@testing-library/react";
import { BalanceCard } from "@/components/dashboard/balance-card";

describe("BalanceCard", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it("renders loading skeleton when isLoading is true", () => {
    const { container } = render(<BalanceCard isLoading />);

    expect(container.querySelector(".animate-pulse")).toBeInTheDocument();
    expect(screen.queryByText("Available Balance")).not.toBeInTheDocument();
  });

  it("renders formatted balance, local equivalent, and exchange rate", () => {
    render(
      <BalanceCard
        balance={{
          available: { usdc: 1234.56, display: "$1,234.56" },
          xlm: 12.5,
        }}
        exchangeRate={1500}
      />,
    );

    expect(screen.getByText("Total Portfolio Value")).toBeInTheDocument();
    expect(screen.getByText("$1,234.56")).toBeInTheDocument();
    expect(screen.getByText(/₦1,500\/\$1/)).toBeInTheDocument();
    expect(screen.getByText("XLM Reserve: 12.50 XLM")).toBeInTheDocument();
  });

  it("falls back to zeroed values when balance is null", () => {
    render(<BalanceCard balance={null} exchangeRate={1500} />);

    expect(screen.getByText("$0.00")).toBeInTheDocument();
    expect(screen.getByText("XLM Reserve: 0.00 XLM")).toBeInTheDocument();
  });

  it("toggles XLM reserve info tooltip on button click", () => {
    render(
      <BalanceCard
        balance={{ usdc: 50 }}
        xlmBalance={2.5}
        exchangeRate={1500}
      />,
    );

    expect(screen.getByText("$50.00")).toBeInTheDocument();
    expect(screen.getByText("XLM Reserve: 2.50 XLM")).toBeInTheDocument();

    const infoButton = screen.getByRole("button", {
      name: "XLM reserve information",
    });
    expect(
      screen.queryByText(/XLM reserves keep your Stellar account active/),
    ).not.toBeInTheDocument();

    fireEvent.click(infoButton);
    expect(
      screen.getByText(/XLM reserves keep your Stellar account active/),
    ).toBeInTheDocument();
  });
});
