export default function AuthBackdrop() {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden md:inset-y-6 md:left-6 md:right-1/2 md:rounded-[32px] md:border md:border-white/10 md:shadow-2xl">
      <div
        className="absolute inset-0 scale-[1.08] bg-cover bg-center blur-md md:scale-100 md:blur-none"
        style={{ backgroundImage: "url('/images/welcome-couple.jpeg')" }}
      />
      <div className="absolute inset-0 bg-black/40 md:bg-gradient-to-t md:from-black/80 md:via-black/20 md:to-black/30" />
    </div>
  );
}
