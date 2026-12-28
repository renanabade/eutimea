import type { ReactElement } from "react";
import { expect, it, vi } from "vitest";
import { ALL_THEMES } from "../shared/themes";
import { ThemePicker } from "../src/features/settings/ThemePicker";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

it("keeps every theme discoverable while locked selections only open a preview", () => {
  const apply = vi.fn(),
    preview = vi.fn();
  const gallery = ThemePicker({
    value: "tinta",
    mode: "light",
    claims: ["neutro"],
    premiumThemes: false,
    disabled: false,
    onChange: apply,
    onLocked: preview,
  });
  const choices = gallery.props.children as ReactElement<{ onClick: () => void; "aria-pressed": boolean }>[];
  expect(choices.map((choice) => choice.key).sort()).toEqual([...ALL_THEMES].sort());
  choices.find((choice) => choice.key === "aurora")!.props.onClick();
  expect(preview).toHaveBeenCalledWith("aurora");
  expect(apply).not.toHaveBeenCalled();
  choices.find((choice) => choice.key === "neutro")!.props.onClick();
  expect(apply).toHaveBeenCalledWith("neutro");
  expect(choices.find((choice) => choice.key === "tinta")!.props["aria-pressed"]).toBe(true);
});

it("allows an entitled theme selection without routing to an offer", () => {
  const apply = vi.fn(),
    preview = vi.fn();
  const gallery = ThemePicker({
    value: "tinta",
    mode: "dark",
    claims: [],
    premiumThemes: true,
    disabled: false,
    onChange: apply,
    onLocked: preview,
  });
  const choices = gallery.props.children as ReactElement<{ onClick: () => void }>[];
  choices.find((choice) => choice.key === "aurora")!.props.onClick();
  expect(apply).toHaveBeenCalledWith("aurora");
  expect(preview).not.toHaveBeenCalled();
});
