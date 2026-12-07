// All gameplay tuning lives here. Units: metres, seconds, radians.
// The sim runs in a 2D "sky plane": x = left/right, y = up/away from the rooftops.
// Rooftop anchors sit on y = 0. The renderer tilts this plane into 3D.

export const CONFIG = {
  step: 1 / 60,
  countdownSeconds: 3,
  roundSeconds: 300,
  livesPerRound: 3,
  respawnSeconds: 5,
  spawnInvulnSeconds: 2,
  minKiteHeight: 6, // below this the kite hits the rooftops and is lost

  wind: {
    startX: 1.2, // sideways drift, m/s
    maxX: 3,
    shiftEverySeconds: 90,
    blendRate: 0.15,
  },

  kite: {
    turnRate: 3.2, // rad/s the player can turn the nose (pulling or not)
    settleRate: 1.6, // how quickly a hands-off kite on a taut line settles nose-up
    wobble: 0.12, // rad of gentle side-to-side wobble while settled
    slackTurnRate: 0.9, // rad/s lazy turn while the line is slack
    thrust: 40, // m/s^2 along the nose while pulling
    maxSpeed: 28,
    drag: 1.7, // how quickly velocity relaxes back to the wind drift
    sink: 3.2, // m/s fall while slack
    tautLift: 0.8, // m/s outward push while the line is taut
    releaseSpeed: 14, // m/s the kite runs away from you while releasing
    groundSafety: 30, // below this height, pulling slows the kite's fall more the lower it is
  },

  line: {
    startLength: 50, // kites launch straight up on a taut line of this length
    takeUpRate: 10, // m/s of slack gathered in automatically when hands-off
    minLength: 25,
    maxLength: 170,
    reelRate: 6, // m/s of line pulled in while pulling
    maxHealth: 100,
    regen: 8, // health per second once out of contact
    regenDelay: 1.5,
  },

  pech: {
    damage: 0.85, // global tuning constant (k in the design doc)
    relativeFactor: 0.5, // how much plain line-on-line motion saws
    techniqueBonus: 1.35, // multiplier for using the right move
    sharpness: 1, // manja sharpness, same for everyone in the prototype
  },

  loot: {
    fallSeconds: 8,
    radius: 3.5,
    fallSpeed: 4,
  },

  score: {
    cut: 100,
    cutHigherRanked: 50,
    cutLeader: 100,
    loot: 25,
    survive: 50,
    lastKite: 100, // bonus for the only player with kites left when the round ends early
    roundWinner: 200,
  },
};
