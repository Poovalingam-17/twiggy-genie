"use client";

export function VegMark({
  vegType,
  jainFriendly = false,
}: {
  vegType: "veg" | "egg" | "nonveg";
  jainFriendly?: boolean;
}) {
  const color =
    vegType === "veg"
      ? "#1B7F3A"
      : vegType === "egg"
        ? "#8A5A00"
        : "#C62828";
  const label =
    vegType === "veg"
      ? jainFriendly
        ? "Jain-friendly vegetarian"
        : "Vegetarian"
      : vegType === "egg"
        ? "Contains egg"
        : "Non-vegetarian";

  return (
    <span className="inline-flex shrink-0 items-center gap-1" title={label}>
      <svg
        width="13"
        height="13"
        viewBox="0 0 14 14"
        aria-label={label}
        role="img"
        className="shrink-0"
      >
        <rect
          x="1"
          y="1"
          width="12"
          height="12"
          fill="#FFFFFF"
          stroke={color}
          strokeWidth="1.5"
        />
        {vegType === "nonveg" ? (
          <polygon points="7,3.5 10.5,10 3.5,10" fill={color} />
        ) : (
          <circle cx="7" cy="7" r="3" fill={color} />
        )}
      </svg>
      {jainFriendly && vegType === "veg" && (
        <span className="text-[11px] font-semibold leading-none text-[#1B7F3A]">J</span>
      )}
    </span>
  );
}

export function ChilliScale({ level }: { level: number }) {
  const clamped = Math.max(0, Math.min(5, Math.round(level)));
  const label = `Spice level ${clamped} out of 5`;

  return (
    <span
      className="inline-flex shrink-0 items-center gap-0.5"
      role="img"
      aria-label={label}
      title={label}
    >
      {[1, 2, 3, 4, 5].map((idx) => {
        const filled = idx <= clamped;
        return (
          <svg
            key={idx}
            width="10"
            height="12"
            viewBox="0 0 10 12"
            aria-hidden="true"
          >
            <path
              d="M6.2 1.2C6.4 2.4 5.9 2.9 5.5 3.3C7.2 3.8 7.8 6.2 6.8 8.4C5.9 10.2 3.8 11 2.2 10.6C3.5 9.6 3.9 7.8 3.6 6.2C3.3 4.8 3.9 3.6 4.9 3.3C4.8 2.4 5.3 1.5 6.2 1.2Z"
              fill={filled ? "#C62828" : "none"}
              stroke={filled ? "#C62828" : "#9AA5B8"}
              strokeWidth="0.9"
              strokeLinejoin="round"
            />
          </svg>
        );
      })}
    </span>
  );
}

export function CounterLogoMark() {
  return (
    <svg
      width="22"
      height="22"
      viewBox="0 0 24 24"
      aria-hidden="true"
      className="shrink-0"
    >
      <rect x="3" y="2" width="18" height="20" fill="#14213D" />
      <rect x="6" y="6" width="12" height="2" fill="#F2A900" />
      <rect x="6" y="10" width="8" height="1.8" fill="#FBFCFD" />
      <rect x="6" y="14" width="12" height="1.8" fill="#FBFCFD" />
      <polygon points="3,22 6,19 9,22 12,19 15,22 18,19 21,22" fill="#FBFCFD" />
    </svg>
  );
}
