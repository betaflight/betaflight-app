/*
 * This file is part of Betaflight.
 *
 * Betaflight is free software. You can redistribute this software
 * and/or modify this software under the terms of the GNU General
 * Public License as published by the Free Software Foundation,
 * either version 3 of the License, or (at your option) any later
 * version.
 *
 * Betaflight is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.
 *
 * See the GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public
 * License along with this software.
 *
 * If not, see <http://www.gnu.org/licenses/>.
 */

// The limits for the PSAS settings, to follow firmwares betaflight/src/main/flight/psas.h file
export const PSAS_LIMITS = {
    STICK_GAIN_MIN: 5,
    STICK_GAIN_MAX: 200,
    DAMPING_GAIN_MAX: 500,
    DAMPING_FILTER_FREQ_MAX: 200,
    ACCEL_FILTER_FREQ_MAX: 100,
    STABILITY_GAIN_MAX: 300,
    PITCH_ACCEL_P_GAIN_MAX: 1000,
    PITCH_ACCEL_I_GAIN_MAX: 255,
    PITCH_POSITIVE_ACCEL_MIN: 20,
    PITCH_POSITIVE_ACCEL_MAX: 255,
    PITCH_NEGATIVE_ACCEL_MIN: 10,
    PITCH_NEGATIVE_ACCEL_MAX: 255,
    WING_LOAD_MAX: 1500,
    AIR_DENSITY_MIN: 800,
    AIR_DENSITY_MAX: 1300,
    LIFT_C_LIMIT_MIN: 5,
    LIFT_C_LIMIT_MAX: 25,
    AOA_LIMITER_GAIN_MAX: 255,
    LIFT_COEF_FILTER_FREQ_MIN: 10,
    LIFT_COEF_FILTER_FREQ_MAX: 255,
    AOA_LIMITER_FORECAST_TIME_MAX: 255,
    AOA_LIMITER_TAU_RETURN_MIN: 1,
    AOA_LIMITER_TAU_RETURN_MAX: 50,
    SERVO_TIME_MIN: 5,
    SERVO_TIME_MAX: 1000,
    ROLL_TO_YAW_LINK_MAX: 255,
    SPEED_CURVE_ENABLED_MASK_MAX: 63,
    SPEED_OPTIMUM_VREF_MIN: 1,
    SPEED_OPTIMUM_VREF_MAX: 255,
    SPEED_CURVE_POWER_MIN: 5,
    SPEED_CURVE_POWER_MAX: 30,
    SPEED_CURVE_MINIMUM_MIN: 5,
    SPEED_CURVE_MINIMUM_MAX: 100,
    SPEED_CURVE_MAXIMUM_MIN: 100,
    SPEED_CURVE_MAXIMUM_MAX: 500,
    TRIM_DEADBAND_MIN: 5,
    TRIM_DEADBAND_MAX: 100,
    TRIM_LOWPASS_TIME_MIN: 200,
    TRIM_LOWPASS_TIME_MAX: 3000,
    TRIM_RATE_MIN: 5,
    TRIM_RATE_MAX: 100,
    TRIM_TAU_RESET_MIN: 50,
    TRIM_TAU_RESET_MAX: 2000,
    TRIMMING_OUTPUT_RANGE: 80,
    TRIMMING_OUTPUT_RANGE_MIN: 1,
} as const;

export default PSAS_LIMITS;
