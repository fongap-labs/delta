/** Build-time values that bundlers replace before client code reaches a browser. */
declare const process: {
  readonly env: {
    readonly NODE_ENV?: string
    readonly DELTA_CLIENT_TITLE?: string
    readonly [name: `DSH_CLIENT_${string}`]: string | undefined
  }
}
