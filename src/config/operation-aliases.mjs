// Add source or ERP spellings to the appropriate list. Keep each operation
// distinct: a machine name such as "Bobst" does not by itself prove a process.
export const operationAliases = {
  printing: {
    PRINTING: ["printing", "print", "offset printing", "offset print", "sheetfed printing"],
    "PRIMER COATING": ["primer coating", "primer coat"],
    "UV COATING": ["uv coating", "uv coat"],
  },
  post_press: {
    "DIE CUTTING": ["die cutting", "die cut", "die-cutting", "punching", "die ct", "die cuting", "d/c"],
    FOILING: ["foiling", "foil stamping", "hot foil"],
    "FOLDER GLUING": ["folder gluing", "folder gluer", "folder-gluer"],
    "AUTO LAMINATION": ["lamination", "laminating", "auto lamination", "automatic lamination", "manual lamination", "thermal lamination"],
    SCODIX: ["scodix", "scodix uv", "scodix u.v.", "scodixuv", "scodex uv"],
    "SPOT UV": ["spot uv", "spot u.v.", "spot ultraviolet"],
    CORRUGATION: ["corrugation", "corrugated"],
    FITTING: ["fitting"],
    "QUALITY CHECK": ["quality check", "quality inspection", "qc"],
  },
  binding: {
    "PERFECT BINDING": ["perfect binding", "perfect bind", "binding"],
    "THREAD SEWING": ["thread sewing", "thread-sewing", "sewing"],
    "SADDLE STITCHING": ["saddle stitching", "saddle stitch", "big saddle"],
    FOLDING: ["folding", "folder"],
    PACKING: ["packing", "boxing", "box packing"],
    "SHRINK PACKING": ["shrink packing", "shrink pack"],
  },
};
