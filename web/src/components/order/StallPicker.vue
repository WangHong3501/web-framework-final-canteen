<script>
export default {
  props: {
    groups: { type: Array, required: true },
    modelValue: { type: String, required: true },
    combinedOption: { type: Object, default: null },
    disabled: Boolean,
  },
  emits: ['update:modelValue'],
}
</script>

<template>
  <fieldset v-if="groups.length > 1" class="stall-picker" :disabled="disabled">
    <legend>选择本次结算方式</legend>
    <p>支持多档口一次合并下单（各档口商家仅负责各自菜品出货），也可按单个档口分开结算。</p>
    <div class="stall-picker__choices">
      <label
        v-if="combinedOption"
        class="stall-picker__combined"
        :class="{ selected: modelValue === combinedOption.key }"
      >
        <input
          type="radio"
          name="checkout-stall"
          :checked="modelValue === combinedOption.key"
          @change="$emit('update:modelValue', combinedOption.key)"
        />
        <span class="stall-picker__text">
          <span class="stall-picker__name">{{ combinedOption.stall }}</span>
          <small>{{ combinedOption.count }} 份 · 各档口分别出货</small>
        </span>
        <strong>¥{{ combinedOption.subtotal.toFixed(2) }}</strong>
      </label>
      <label
        v-for="group in groups"
        :key="group.key"
        :class="{ selected: modelValue === group.key }"
      >
        <input
          type="radio"
          name="checkout-stall"
          :checked="modelValue === group.key"
          @change="$emit('update:modelValue', group.key)"
        />
        <span class="stall-picker__text">
          <span class="stall-picker__name">{{ group.stall }}</span>
          <small>{{ group.count }} 份</small>
        </span>
        <strong>¥{{ group.subtotal.toFixed(2) }}</strong>
      </label>
    </div>
  </fieldset>
</template>

<style scoped>
.stall-picker {
  margin: 0 0 var(--space-4);
  padding: 0;
  border: 0;
  min-width: 0;
}
.stall-picker legend {
  font-weight: var(--fw-semibold);
}
.stall-picker p {
  margin: var(--space-1) 0 var(--space-2);
  font-size: var(--fs-13);
  color: var(--muted);
}
.stall-picker__choices {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 240px), 1fr));
  gap: var(--space-2);
}
.stall-picker label {
  display: flex;
  align-items: center;
  gap: var(--space-2);
  min-height: var(--size-control-mobile);
  padding: var(--space-2) var(--space-3);
  border: 1px solid var(--line);
  border-radius: var(--radius-md);
  background: var(--surface);
  cursor: pointer;
}
.stall-picker__text {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
  line-height: 1.3;
}
.stall-picker__name {
  font-weight: var(--fw-medium);
  color: var(--ink);
}
.stall-picker small {
  color: var(--muted);
  font-size: var(--fs-12);
}
.stall-picker label.selected {
  background: var(--brand-50);
  border-color: var(--forest);
}
.stall-picker input {
  accent-color: var(--forest);
  flex-shrink: 0;
}
.stall-picker strong {
  margin-left: auto;
  flex-shrink: 0;
  white-space: nowrap;
  font-variant-numeric: tabular-nums;
}
</style>
