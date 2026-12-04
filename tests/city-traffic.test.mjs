import assert from "node:assert/strict";
import { test } from "node:test";
import {
    AMBER, CAR_GAP, CAR_HALF_LENGTH, CAR_HALF_WIDTH, CELL_SIZE, CROSSWALK_CENTER,
    CROSSWALK_HALF, CYCLE, GREEN, HALF_ROAD, PARKED_HALF_LENGTH, PARKED_HALF_WIDTH,
    GRID_COLUMNS, PEDESTRIAN_RADIUS, RED, STOP_CENTER, TRAFFIC_LENGTH, TRAFFIC_ROWS, TRAFFIC_WIDTH,
    createTraffic, modulo, signalTime, vehicleSignal,
} from "../web/city-traffic.mjs";

function seededRandom() {
    let seed = 2714;
    return () => {
        seed = (seed + 0x6d2b79f5) | 0;
        let bits = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        bits = (bits + Math.imul(bits ^ (bits >>> 7), 61 | bits)) ^ bits;
        return ((bits ^ (bits >>> 14)) >>> 0) / 4294967296;
    };
}

function coordinates(actor, out) {
    const road = actor.road * CELL_SIZE + actor.lateral;
    out.x = modulo(actor.axis === 0 ? road : actor.along, TRAFFIC_WIDTH);
    out.z = modulo(actor.axis === 0 ? actor.along : road, TRAFFIC_LENGTH);
}

function localJunction(actor) {
    return actor.axis === 0 ? [actor.road, actor.junction] : [actor.junction, actor.road];
}

test("the six vehicle signal phases repeat and stagger across the grid", () => {
    const samples = [0, 15, 17.4, 20, 35, 37.4, CYCLE];
    assert.deepEqual(samples.map(time => [0, 1].map(axis => vehicleSignal(signalTime(time - 15, 0, 0, axis)))),
        [[GREEN, RED], [AMBER, RED], [RED, RED], [RED, GREEN], [RED, AMBER], [RED, RED], [GREEN, RED]]);
    assert.equal(signalTime(0, 0, -1, 0), signalTime(0, 0, 7, 0));
    assert.equal(signalTime(0, -2, 0, 1), signalTime(0, 3, 0, 1));
    assert.notEqual(signalTime(0, 0, -1, 0), signalTime(0, 0, -2, 0));
});

test("three minutes of traffic, grid crossings, yielding and queues keep all swept bounds clear", () => {
    const traffic = createTraffic(seededRandom());
    const { cars, pedestrians } = traffic;
    const actors = [...cars, ...pedestrians];
    const bounds = actors.map((actor, i) => {
        const movingCar = i < cars.length && !actor.parked;
        const length = actor.parked ? PARKED_HALF_LENGTH : movingCar ? CAR_HALF_LENGTH : PEDESTRIAN_RADIUS;
        const width = actor.parked ? PARKED_HALF_WIDTH : movingCar ? CAR_HALF_WIDTH : PEDESTRIAN_RADIUS;
        return { x: 0, z: 0, halfX: actor.axis === 0 ? width : length, halfZ: actor.axis === 0 ? length : width };
    });
    const binSize = 12;
    const columns = TRAFFIC_WIDTH / binSize;
    const rows = TRAFFIC_LENGTH / binSize;
    const bins = new Int32Array(columns * rows);
    const next = new Int32Array(actors.length);
    const wasCrossing = new Uint8Array(actors.length);
    const redStops = new Set();
    const resumed = new Set();
    const queued = new Set();
    const footWaits = new Set();
    const footCrossings = new Set();
    const gridRows = new Set();
    let slowWalker;
    let yieldedOnGreen = 0;
    let time = 0;

    while (time < 180) {
        const dt = Math.floor(time * 10) % 11 === 0 ? 0.05 : 1 / 60;
        time += dt;
        gridRows.add(Math.round((-26 - time * 6.4) / CELL_SIZE));
        for (let i = 0; i < actors.length; i++) wasCrossing[i] = Number(actors[i].crossing ?? false);
        traffic.step(time, dt);

        bins.fill(-1);
        for (let i = 0; i < actors.length; i++) {
            const bound = bounds[i];
            coordinates(actors[i], bound);
            const bin = Math.floor(bound.z / binSize) * columns + Math.floor(bound.x / binSize);
            next[i] = bins[bin];
            bins[bin] = i;
        }

        for (let i = 0; i < cars.length; i++) {
            const car = cars[i];
            const a = bounds[i];
            const col = Math.floor(a.x / binSize);
            const row = Math.floor(a.z / binSize);
            for (let dz = -1; dz <= 1; dz++) {
                for (let dx = -1; dx <= 1; dx++) {
                    const bin = modulo(row + dz, rows) * columns + modulo(col + dx, columns);
                    for (let j = bins[bin]; j !== -1; j = next[j]) {
                        if (j <= i) continue;
                        const b = bounds[j];
                        const xGap = Math.min(Math.abs(a.x - b.x), TRAFFIC_WIDTH - Math.abs(a.x - b.x));
                        const zGap = Math.min(Math.abs(a.z - b.z), TRAFFIC_LENGTH - Math.abs(a.z - b.z));
                        // Expand by both distances travelled to cover the interval between frames.
                        const other = actors[j];
                        const sweptX = (car.axis === 1 ? car.travel : 0) + (other.axis === 1 ? other.travel : 0);
                        const sweptZ = (car.axis === 0 ? car.travel ?? 0 : 0) + (other.axis === 0 ? other.travel ?? 0 : 0);
                        assert(xGap >= a.halfX + b.halfX + sweptX || zGap >= a.halfZ + b.halfZ + sweptZ,
                            `overlap at ${time.toFixed(3)}s between ${i} and ${j}`);
                        if (j < cars.length && !car.parked && car.speed < 0.05) {
                            const ahead = cars[j];
                            const gap = car.axis === 0 ? zGap : xGap;
                            if (car.axis === ahead.axis && car.road === ahead.road && car.lateral === ahead.lateral
                                && ahead.speed < 0.05 && gap < 2 * CAR_HALF_LENGTH + CAR_GAP + 0.32) queued.add(i);
                        }
                    }
                }
            }
            if (car.parked) continue;
            const [gx, gz] = localJunction(car);
            const aspect = vehicleSignal(signalTime(time, gx, gz, car.axis));
            const distance = car.direction * (car.junction * CELL_SIZE - car.along);
            if (car.crossing && !wasCrossing[i]) {
                assert.equal(aspect, GREEN);
                if (redStops.has(i)) resumed.add(i);
            }
            if (!car.crossing) {
                assert(distance >= STOP_CENTER - 1e-8);
                if (car.speed < 0.05 && distance < STOP_CENTER + 0.10) {
                    if (aspect === RED) redStops.add(i);
                    if (aspect === GREEN && slowWalker?.crossing && slowWalker.axis !== car.axis) {
                        const [personX, personZ] = localJunction(slowWalker);
                        if (modulo(gx - personX, GRID_COLUMNS) === 0 && modulo(gz - personZ, TRAFFIC_ROWS) === 0) {
                            yieldedOnGreen++;
                        }
                    }
                }
            }
        }

        for (let i = 0; i < pedestrians.length; i++) {
            const person = pedestrians[i];
            const roadDistance = Math.abs(modulo(person.along + CELL_SIZE / 2, CELL_SIZE) - CELL_SIZE / 2);
            if (!person.crossing) {
                assert(roadDistance >= HALF_ROAD + PEDESTRIAN_RADIUS - 1e-8);
                if (person.speed < 0.05 && roadDistance < HALF_ROAD + PEDESTRIAN_RADIUS + 0.25) footWaits.add(i);
            } else if (!wasCrossing[i + cars.length]) {
                const [gx, gz] = localJunction(person);
                assert(signalTime(time, gx, gz, person.axis) < 8.5);
                assert(Math.abs(Math.abs(person.lateral) - CROSSWALK_CENTER) < CROSSWALK_HALF);
                footCrossings.add(i);
                if (!slowWalker && time > 4 && footWaits.has(i) && person.axis === 0) {
                    slowWalker = person;
                    person.cruise = 0.58; // Force a late clearance that outlasts the next green.
                }
            }
        }
        if (slowWalker && !slowWalker.crossing) slowWalker.cruise = 1.75;
    }

    assert(gridRows.size >= 8);
    assert(redStops.size > 30 && queued.size > 20 && resumed.size > 30);
    assert(footWaits.size > 30 && footCrossings.size > 30);
    assert(yieldedOnGreen > 0, "traffic must wait for the slow walker even with a green light");
    console.log({ seconds: Math.round(time), gridRows: gridRows.size, cars: cars.length,
        pedestrians: pedestrians.length, redStops: redStops.size, queued: queued.size, resumed: resumed.size,
        footWaits: footWaits.size, footCrossings: footCrossings.size, yieldedOnGreen });
});
