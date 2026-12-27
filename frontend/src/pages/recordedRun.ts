/**
 * A real run, copied from the API: the Titanic dataset, plan v4, run 466f34df.
 *
 * Recorded output, labelled as such on the landing page and used nowhere else. The rows
 * themselves are in `landing/rows`.
 */

export const RECORDED_RUN = {
  /** Macro F1 on the held-out rows of the best of four trivial strategies. */
  baseline: 0.487526,
  models: [
    { family: "svm_rbf", label: "SVM (RBF kernel)", cv: 0.805595, sd: 0.024391, heldOut: 0.80405, folds: [0.820126, 0.786658, 0.837183, 0.769227, 0.814783] },
    { family: "gradient_boosting", label: "Gradient Boosting", cv: 0.794069, sd: 0.024714, heldOut: 0.797241, folds: [0.82694, 0.761964, 0.817949, 0.775884, 0.787607] },
    { family: "random_forest", label: "Random Forest", cv: 0.792006, sd: 0.019604, heldOut: 0.773388, folds: [0.798413, 0.776841, 0.805766, 0.762591, 0.816419] },
    { family: "logistic_regression", label: "Logistic Regression", cv: 0.778278, sd: 0.025425, heldOut: 0.79865, folds: [0.770228, 0.769355, 0.802778, 0.73945, 0.80958] },
    { family: "knn", label: "K-Nearest Neighbours", cv: 0.768305, sd: 0.020471, heldOut: 0.78399, folds: [0.751697, 0.805136, 0.772975, 0.747753, 0.763963] },
    { family: "decision_tree", label: "Decision Tree", cv: 0.759915, sd: 0.023959, heldOut: 0.795991, folds: [0.715199, 0.768548, 0.774221, 0.757491, 0.784115] },
  ],
  files: [
    { name: "train.parquet", bytes: 16847, about: "Prepared training rows" },
    { name: "test.parquet", bytes: 10703, about: "Prepared held-out rows" },
    { name: "pipeline.py", bytes: 46442, about: "A script that repeats the preparation without ML-BenchX" },
    { name: "pipeline.joblib", bytes: 6249, about: "The fitted transformers" },
    { name: "plan.json", bytes: 11941, about: "Every decision, its reason and who made it" },
    { name: "schema.json", bytes: 3881, about: "Which feature came from which column" },
    { name: "log.json", bytes: 10823, about: "Each preparation step, in order" },
    { name: "models.json", bytes: 16798, about: "All six models with every score" },
    { name: "explanation.json", bytes: 1559, about: "What the selected model relied on" },
  ],
};
