import {
  hashBulkRequest,
  normalizeBulkRequest,
} from "../../src/modules/bulk-jobs/request-normalization";
describe("bulk request normalization", () => {
  it("hashes equivalent field order and UTC timestamps identically", () => {
    const a = normalizeBulkRequest({
      destinationStageId: "2",
      filters: {
        ownerId: "u",
        status: "open",
        createdFrom: "2025-01-01T00:00:00Z",
      },
    });
    const b = normalizeBulkRequest({
      destinationStageId: "2",
      filters: {
        createdFrom: "2025-01-01T00:00:00.000Z",
        status: "open",
        ownerId: "u",
      },
    });
    expect(hashBulkRequest(a)).toBe(hashBulkRequest(b));
    expect(hashBulkRequest(a)).not.toBe(
      hashBulkRequest(
        normalizeBulkRequest({
          destinationStageId: "3",
          filters: {
            ownerId: "u",
            status: "open",
            createdFrom: "2025-01-01T00:00:00Z",
          },
        }),
      ),
    );
  });
  it("rejects inverted bounds", () => {
    expect(() =>
      normalizeBulkRequest({
        destinationStageId: "2",
        filters: { minValueMinor: 5, maxValueMinor: 4 },
      }),
    ).toThrow();
    expect(() =>
      normalizeBulkRequest({
        destinationStageId: "2",
        filters: {
          createdFrom: "2026-01-01T00:00:00Z",
          createdTo: "2025-01-01T00:00:00Z",
        },
      }),
    ).toThrow();
  });
});
