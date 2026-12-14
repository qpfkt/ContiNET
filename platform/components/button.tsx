// Adapted from the shadcn/ui New York button. Only native buttons are needed.
import { cva, type VariantProps } from "class-variance-authority";
const buttonVariants = cva(
  "inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-lg border px-3 py-2 text-sm font-medium transition-colors disabled:opacity-40 enabled:cursor-pointer focus-visible:ring-2",
  {
    variants: {
      variant: {
        default:
          "bg-[#bb3b26] text-white border-transparent hover:bg-[#9b301f]",
        outline: "border-line hover:bg-soft",
        destructive: "text-red-500 border-line hover:bg-soft",
      },
    },
    defaultVariants: { variant: "outline" },
  },
);
export function Button({
  variant = "outline",
  className,
  type = "button",
  ...props
}: React.ComponentProps<"button"> & VariantProps<typeof buttonVariants>) {
  return (
    <button
      type={type}
      data-slot="button"
      data-variant={variant}
      className={buttonVariants({ variant, className })}
      {...props}
    />
  );
}
