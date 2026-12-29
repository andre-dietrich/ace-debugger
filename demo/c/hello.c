#include <stdio.h>

int square(int x) {
  int result = x * x;
  return result;
}

int main(void) {
  int sum = 0;
  for (int i = 1; i <= 3; i++) {
    sum += square(i);
  }
  printf("sum %d\n", sum);
  return 0;
}
