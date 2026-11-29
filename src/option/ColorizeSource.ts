export class ColorizeSource {
  private static readonly _values: ColorizeSource[] = [];

  /** Color every internal-link suggestion (the default; full resolution chain). */
  static readonly ANY = new ColorizeSource("any");
  /**
   * Color only suggestions whose link text Link Colorer has already pinned
   * (its color cache: the current page plus pages opened this session); the
   * rest keep the theme default. The cheap variant for A/B testing popup
   * render cost.
   */
  static readonly CACHED_ONLY = new ColorizeSource("cachedOnly");

  private constructor(readonly name: string) {
    ColorizeSource._values.push(this);
  }

  static fromName(name: string): ColorizeSource {
    // Migration-free: unknown stored values degrade to the default source.
    return (
      ColorizeSource._values.find((x) => x.name === name) ?? ColorizeSource.ANY
    );
  }

  static values(): ColorizeSource[] {
    return ColorizeSource._values;
  }
}
