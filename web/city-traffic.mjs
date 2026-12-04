export const CELL_SIZE = 144;
export const ROAD_W = 18;
export const HALF_ROAD = ROAD_W * 0.5;
export const CROSSWALK_CENTER = 11.55;
export const CROSSWALK_HALF = 1.95;
export const STOP_LINE = 14.4;

// Conservative bounds include the vehicle pods and the umbrella canopy.
export const CAR_HALF_WIDTH = 1.90;
export const CAR_HALF_LENGTH = 3.10;
export const PARKED_HALF_WIDTH = 2.40;
export const PARKED_HALF_LENGTH = 3.70;
export const PEDESTRIAN_RADIUS = 1.75;
export const CAR_GAP = 1.7;
export const STOP_CENTER = STOP_LINE + CAR_HALF_LENGTH + 0.30;
const CLEAR_CENTER = CROSSWALK_CENTER + CROSSWALK_HALF + CAR_HALF_LENGTH + 0.30;
const CURB = HALF_ROAD + PEDESTRIAN_RADIUS + 0.15;
const PEDESTRIAN_GAP = 2.9;
const CAR_BRAKE = 4.8;
const CAR_ACCEL = 2.7;

export const GRID_COLUMNS = 5;
export const TRAFFIC_ROWS = 8;
export const TRAFFIC_WIDTH = GRID_COLUMNS * CELL_SIZE;
export const TRAFFIC_LENGTH = TRAFFIC_ROWS * CELL_SIZE;

export const RED = 0;
export const AMBER = 1;
export const GREEN = 2;
const GREEN_TIME = 15;
const AMBER_TIME = 2.4;
const HALF_CYCLE = 20;
export const CYCLE = HALF_CYCLE * 2;
const WALK_TIME = 8.5;

export function modulo(value, span) {
    return value - Math.floor(value / span) * span;
}

// Stagger consecutive intersections while keeping the phase at each world
// coordinate continuous through camera grid recycling.
export function signalTime(time, gx, gz, axis) {
    return modulo(time + 15 + gx * (CYCLE / GRID_COLUMNS) + gz * (CYCLE / TRAFFIC_ROWS) - axis * HALF_CYCLE, CYCLE);
}

export function vehicleSignal(clock) {
    if (clock < GREEN_TIME) return GREEN;
    if (clock < GREEN_TIME + AMBER_TIME) return AMBER;
    return RED;
}

export function createTraffic(random) {
    const cars = [];
    const pedestrians = [];
    const carLanes = [];
    const footLanes = [];
    // World coordinates repeat on a ring beyond the visible grid. Both axes
    // share the same periodic intersections, so recycling is only a view transform.
    const carsInJunction = new Uint16Array(GRID_COLUMNS * TRAFFIC_ROWS * 2);
    const peopleInCrossing = new Uint16Array(carsInJunction.length);

    function addLane(actors, lanes, axis, road, lateral, direction, count, speed, pedestrian) {
        const span = axis === 0 ? TRAFFIC_LENGTH : TRAFFIC_WIDTH;
        const lane = [];
        lanes.push(lane);
        const spacing = span / count;
        const offset = random() * spacing;
        for (let i = 0; i < count; i++) {
            let along = (i + random() * 0.34) * spacing + offset - span * 0.5;
            const limit = pedestrian ? CURB : STOP_CENTER;
            const center = Math.round(along / CELL_SIZE) * CELL_SIZE;
            if (Math.abs(along - center) < limit) along = center - direction * limit;
            const headingX = axis === 1 ? direction : 0;
            const headingZ = axis === 0 ? direction : 0;
            const actor = {
                axis, road, lateral, direction, along, headingX, headingZ, span,
                yaw: axis === 0 ? (direction > 0 ? 0 : Math.PI) : direction * Math.PI * 0.5,
                crossing: false,
                junction: Math.ceil(direction * along / CELL_SIZE) * direction,
                phase: random() * Math.PI * 2,
                cruise: speed * (0.91 + random() * 0.18),
                speed: 0,
                travel: 0,
            };
            lane.push(actor);
            actors.push(actor);
        }
    }

    for (let row = 0; row < TRAFFIC_ROWS; row++) {
        cars.push({
            axis: 0, road: 0, lateral: 7.05, along: -51 - row * CELL_SIZE, speed: 0,
            yaw: -0.06, headingX: Math.sin(-0.06), headingZ: Math.cos(-0.06),
            phase: row * 2.35, parked: true,
        });
    }
    for (let direction = -1; direction <= 1; direction += 2) {
        for (let column = -1; column <= 1; column++) {
            addLane(cars, carLanes, 0, column, direction * 2.55, direction, column === 0 ? 19 : 10,
                column === 0 ? 11.8 : 14.0, false);
            for (let side = -1; side <= 1; side += 2) {
                addLane(pedestrians, footLanes, 0, column, side * (CROSSWALK_CENTER + 0.36) + direction * 0.50,
                    direction, column === 0 ? 23 : 9, 1.82, true);
            }
        }
        for (let row = 0; row < TRAFFIC_ROWS; row++) {
            addLane(cars, carLanes, 1, row, -direction * 3.4, direction, 10, 13.2, false);
            for (let side = -1; side <= 1; side += 2) {
                addLane(pedestrians, footLanes, 1, row, side * (CROSSWALK_CENTER + 0.36) + direction * 0.50,
                    direction, 12, 1.82, true);
            }
        }
    }

    function junctionSlot(gx, gz, axis) {
        return 2 * (modulo(gz, TRAFFIC_ROWS) * GRID_COLUMNS + modulo(gx, GRID_COLUMNS)) + axis;
    }

    function actorSlot(actor, axis) {
        return actor.axis === 0 ? junctionSlot(actor.road, actor.junction, axis)
            : junctionSlot(actor.junction, actor.road, axis);
    }

    function canWalk(time, gx, gz, vehicleAxis) {
        return signalTime(time, gx, gz, 1 - vehicleAxis) < WALK_TIME
            && carsInJunction[junctionSlot(gx, gz, vehicleAxis)] === 0;
    }

    function updatePeople(time, dt) {
        for (let l = 0; l < footLanes.length; l++) {
            const lane = footLanes[l];
            for (let i = 0; i < lane.length; i++) {
                const person = lane[i];
                const ahead = lane[(i + person.direction + lane.length) % lane.length];
                const dir = person.direction;
                const junction = person.junction * CELL_SIZE;
                const distance = dir * (junction - person.along);
                const gap = modulo(dir * (ahead.along - person.along), person.span);
                let travel = Math.min(person.cruise * dt, Math.max(0, gap - PEDESTRIAN_GAP));
                if (!person.crossing && travel > distance - CURB) {
                    const gx = person.axis === 0 ? person.road : person.junction;
                    const gz = person.axis === 0 ? person.junction : person.road;
                    const room = ahead.crossing && ahead.junction === person.junction
                        || gap > 2 * CURB + PEDESTRIAN_GAP;
                    if (canWalk(time, gx, gz, 1 - person.axis) && room) {
                        person.crossing = true;
                        peopleInCrossing[actorSlot(person, 1 - person.axis)]++;
                    } else {
                        travel = Math.max(0, distance - CURB);
                    }
                }
                person.travel = travel;
            }
            for (let i = 0; i < lane.length; i++) {
                const person = lane[i];
                person.speed = person.travel / dt;
                person.along += person.direction * person.travel;
                if (person.crossing && person.direction * (person.along - person.junction * CELL_SIZE) >= CURB) {
                    person.crossing = false;
                    person.junction += person.direction;
                }
            }
        }
    }

    function updateCars(time, dt) {
        for (let l = 0; l < carLanes.length; l++) {
            const lane = carLanes[l];
            for (let i = 0; i < lane.length; i++) {
                const car = lane[i];
                const dir = car.direction;
                const ahead = lane[(i + dir + lane.length) % lane.length];
                const gap = modulo(dir * (ahead.along - car.along), car.span);
                const headroom = Math.max(0, gap - 2 * CAR_HALF_LENGTH - CAR_GAP);
                let targetSpeed = Math.min(car.cruise, Math.sqrt(ahead.speed ** 2 + 2 * CAR_BRAKE * headroom));
                let limit = headroom;
                let stopDistance = 0;
                if (!car.crossing) {
                    const gx = car.axis === 0 ? car.road : car.junction;
                    const gz = car.axis === 0 ? car.junction : car.road;
                    const clock = signalTime(time, gx, gz, car.axis);
                    const distance = dir * (car.junction * CELL_SIZE - car.along);
                    const slot = junctionSlot(gx, gz, car.axis);
                    stopDistance = Math.max(0, distance - STOP_CENTER);
                    const clearsJunction = gap > distance + CLEAR_CENTER + 2 * CAR_HALF_LENGTH + CAR_GAP;
                    const unobstructed = carsInJunction[slot ^ 1] === 0 && peopleInCrossing[slot] === 0;
                    if (vehicleSignal(clock) !== GREEN || !clearsJunction || !unobstructed) {
                        limit = Math.min(limit, stopDistance);
                    }
                    // Begin braking before a green expires if the car cannot reach its stop line in time.
                    const greenLeft = Math.max(0, GREEN_TIME - clock);
                    const greenReach = (car.speed + 0.5 * CAR_ACCEL * greenLeft) * greenLeft;
                    if (limit === stopDistance || greenReach < stopDistance) {
                        targetSpeed = Math.min(targetSpeed, Math.sqrt(2 * CAR_BRAKE * stopDistance));
                    }
                }

                const speedChange = Math.max(-CAR_BRAKE * dt, Math.min(CAR_ACCEL * dt, targetSpeed - car.speed));
                car.travel = Math.min(limit, Math.max(0, car.speed + speedChange) * dt);
                if (!car.crossing && car.travel > stopDistance) {
                    car.crossing = true;
                    carsInJunction[actorSlot(car, car.axis)]++;
                }
            }
            for (let i = 0; i < lane.length; i++) {
                const car = lane[i];
                car.speed = car.travel / dt;
                car.along += car.direction * car.travel;
                if (car.crossing && car.direction * (car.along - car.junction * CELL_SIZE) >= CLEAR_CENTER) {
                    car.crossing = false;
                    car.junction += car.direction;
                }
            }
        }
    }

    function step(time, dt) {
        if (dt <= 0) return;
        carsInJunction.fill(0);
        peopleInCrossing.fill(0);
        for (let i = 0; i < cars.length; i++) {
            const car = cars[i];
            if (car.crossing) carsInJunction[actorSlot(car, car.axis)]++;
        }
        for (let i = 0; i < pedestrians.length; i++) {
            const person = pedestrians[i];
            if (person.crossing) peopleInCrossing[actorSlot(person, 1 - person.axis)]++;
        }
        updatePeople(time, dt);
        updateCars(time, dt);
    }

    return { cars, pedestrians, step, canWalk };
}
