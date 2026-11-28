export function ErrorBanner({
  message,
  onRetry,
}: {
  message: string;
  onRetry?: () => void;
}) {
  return (
    <div className="rounded-2xl border border-[#f3c0c2] bg-[#fdecec] px-4 py-3 text-sm text-[#c02a2f]">
      <p className="font-semibold">{message}</p>
      {onRetry && (
        <button
          type="button"
          onClick={onRetry}
          className="mt-2 text-xs font-extrabold text-[#c2540a]"
        >
          Retry
        </button>
      )}
    </div>
  );
}

export function GoldEmpty({ children }: { children: import("react").ReactNode }) {
  return (
    <div
      className="rounded-2xl border p-12 text-center"
      style={{
        background: "#ffffff",
        borderColor: "#e8e9ef",
      }}
    >
      <p className="text-[#7b7a88] text-sm font-semibold">{children}</p>
    </div>
  );
}
